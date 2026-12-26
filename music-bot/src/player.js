// The music of one server: its queue, and the loop that plays it.
//
// Everything that is played goes through `#samples`: it takes the samples of one track after the other, changes the
// volume, and hands them to one encoder just in time. Skipping ends that stream and begins another.
import { Refusal } from "./refusal.js";
import { channels, sampleRate, Sound } from "./sound/decode.js";
import { Encoder } from "./sound/encode.js";
import { Gain } from "./sound/gain.js";
import { Pace, realClock } from "./sound/pace.js";
import { reasonOf } from "./stellarr.js";
import { foreign, label, length, named } from "./text.js";

/** The next track is opened this many seconds before its turn. yt-dlp needs some of them. */
const ahead = 20;
const secondsAlone = 60;
const failuresInARow = 3;

/**
 * @typedef {import("./sources/index.js").Track} Track
 * @typedef {{ id: string, name: string | null }} Member
 * @typedef {Track & { by: Member }} Queued
 * @typedef {"off" | "track" | "queue"} Loop
 * @typedef {import("./stellarr.js").VoiceSession} VoiceSession
 *
 * @typedef {object} Saved What outlives a restart.
 * @property {number} at
 * @property {Queued[]} tracks
 * @property {number} volume
 * @property {Loop} loop
 */

/** A track that is being opened or played. It can be closed at any moment, and then nothing of it is left. */
class Opened {
  #stop = new AbortController();

  /** @param {Queued} track @param {(track: Queued, signal: AbortSignal) => Promise<Sound>} open */
  constructor(track, open) {
    this.track = track;
    this.sound = open(track, this.#stop.signal);
    // Whoever plays it hears of a failure. A track that is opened ahead and then removed has nobody.
    this.sound.catch(() => {});
  }

  async close() {
    this.#stop.abort();
    const sound = await this.sound.catch(() => null);
    await sound?.close();
  }
}

export class Player {
  /** What comes after the current track. @type {Queued[]} */
  queue = [];
  /** What was left when the bot stopped or left. It waits for /resume. @type {Queued[]} */
  held = [];
  /** @type {Queued | null} */
  current = null;
  /** @type {Loop} */
  loop = "off";
  /** The members who voted to skip the current track. @type {Set<string>} */
  votes = new Set();
  /** @type {VoiceSession | null} */
  #session = null;
  /** @type {{ stop: AbortController, done: Promise<void> } | null} */
  #run = null;
  /** Whether a stream is ending, so that the next one waits for it. */
  #halting = false;
  /** @type {Opened | null} */
  #playing = null;
  /** @type {Opened | null} */
  #next = null;
  #pace;
  #gain;
  /** The second of the stream in which the current track begins, and the track before it. */
  #from = 0;
  /** @type {Queued | null} */
  #before = null;
  #failures = 0;
  /** Why the sound is paused: by a member, or because nobody listens. @type {Set<"member" | "alone">} */
  #pauses = new Set();
  /** @type {AbortController | null} */
  #leaving = null;
  /** @type {Promise<unknown>} */
  #last = Promise.resolve();

  /**
   * @param {object} options
   * @param {import("./config.js").Config} options.config
   * @param {Pick<import("./sources/index.js").Sources, "open">} options.sources
   * @param {import("./log.js").Log} options.log
   * @param {(text: string) => void} options.tell Says something in the text channel.
   * @param {() => void} [options.onChange] Called when there is something new to store.
   * @param {Saved} [options.saved]
   * @param {import("./sound/pace.js").Clock} [options.clock]
   * @param {() => number} [options.random]
   */
  constructor({ config, sources, log, tell, onChange = () => {}, saved, clock = realClock, random = Math.random }) {
    this.config = config;
    this.log = log;
    this.tell = tell;
    this.onChange = onChange;
    this.clock = clock;
    this.random = random;
    this.volume = saved?.volume ?? config.volume;
    this.loop = saved?.loop ?? "off";
    this.held = saved?.tracks ?? [];
    this.#gain = new Gain(this.volume);
    this.#pace = new Pace(clock);
    /** @param {Queued} track @param {AbortSignal} signal */
    this.open = async (track, signal) => {
      const input = await sources.open(track, { signal });
      return new Sound(input, { loudness: config.loudness, maxSeconds: config.limits.minutes * 60 });
    };
  }

  // --- what a member can ask for ------------------------------------------------------------------

  get joined() { return this.#session !== null; }
  /** The voice channel. A moderator can move the bot to another one while it plays. */
  get channel() { return this.#session?.channelId ?? null; }
  get listeners() { return this.#session?.listeners ?? 0; }
  get paused() { return this.#pauses.has("member"); }

  /** How far the current track is, in seconds. */
  get position() { return Math.max(0, this.#pace.heard - this.#from); }

  /**
   * Puts tracks at the end of the queue, and comes to the voice channel if the bot is not there yet.
   * @param {Queued[]} tracks
   * @param {() => Promise<VoiceSession>} come
   * @returns {Promise<{ place: number, wait: number | null }>} `place` 0 plays now. `wait` is null when nobody can tell how long.
   */
  add(tracks, come) {
    return this.#alone(async () => {
      if (!this.#session) this.#enter(await come());
      const before = [...(this.current ? [this.current] : []), ...this.queue];
      const known = this.loop === "off" && before.every(({ seconds }) => seconds !== null);
      const wait = known ? before.reduce((sum, { seconds }) => sum + (seconds ?? 0), 0) - (this.current ? this.position : 0) : null;
      this.queue.push(...tracks);
      this.#queueChanged();
      this.#play();
      return { place: before.length, wait };
    });
  }

  /** Goes on to the next track. */
  skip() {
    return this.#alone(async () => {
      const skipped = this.#audible;
      if (!skipped) return null;
      // For two seconds the next track is on its way and the last one is still heard. Then it begins once more.
      if (skipped === this.current) this.#forward({ skipped: true });
      await this.#halt();
      this.#pause("member", false);
      this.#play();
      if (!this.current) this.#session?.setNowPlaying(null);
      return { skipped, next: /** @type {Queued | null} */ (this.current) };
    });
  }

  /** False when it was paused already. */
  pause() {
    if (this.paused) return false;
    this.#pause("member", true);
    return true;
  }

  /**
   * Goes on with the paused track, or with the queue from before a restart.
   * @param {() => Promise<VoiceSession>} come
   * @returns {Promise<Queued | null>} What plays now, or null when there is nothing.
   */
  resume(come) {
    return this.#alone(async () => {
      if (!this.paused && this.held.length > 0) {
        if (!this.#session) this.#enter(await come());
        this.queue.push(...this.held.splice(0));
        this.#failures = 0;
        this.#queueChanged();
        this.#play();
      } else if (!this.paused) return null;
      this.#pause("member", false);
      return this.current;
    });
  }

  /** Forgets the queue and leaves. */
  stop() {
    return this.#alone(async () => {
      this.queue = [];
      this.held = [];
      this.current = null;
      this.loop = "off";
      await this.#halt();
      await this.#part();
      this.onChange();
    });
  }

  /** Leaves and keeps the queue for /resume. */
  leave() { return this.#alone(() => this.#clear()); }

  /** Takes a track out of the queue. @param {number} place 1 is the next one. */
  remove(place) {
    const [removed] = this.queue.splice(place - 1, 1);
    this.#queueChanged();
    return removed ?? null;
  }

  shuffle() {
    const { queue } = this;
    for (let at = queue.length - 1; at > 0; at--) {
      const other = Math.floor(this.random() * (at + 1));
      [queue[at], queue[other]] = [queue[other], queue[at]];
    }
    this.#queueChanged();
  }

  /** @param {Loop} loop */
  setLoop(loop) {
    this.loop = loop;
    this.#queueChanged();
  }

  /** Heard after about two seconds, without a break. @param {number} percent */
  setVolume(percent) {
    this.volume = percent;
    this.#gain.set(percent);
    this.onChange();
  }

  /** @returns {Saved | null} Null when there is nothing worth keeping. */
  save() {
    const tracks = [...(this.current ? [this.current] : []), ...this.queue, ...this.held];
    if (tracks.length === 0 && this.volume === this.config.volume && this.loop === "off") return null;
    return { at: Date.now(), tracks, volume: this.volume, loop: this.loop };
  }

  // --- playing --------------------------------------------------------------------------------------

  /** Starts the stream, unless it runs or there is nothing to play. */
  #play() {
    if (this.#run || this.#halting || !this.#session) return;
    if (!this.current) this.#forward({});
    if (!this.current) return;
    const session = this.#session;
    const stop = new AbortController();
    /** @type {{ stop: AbortController, done: Promise<void> }} */
    const run = { stop, done: Promise.resolve() };
    this.#run = run;
    this.#planToLeave();
    run.done = this.#stream(session, stop.signal).then(() => {
      if (this.#run !== run) return;
      this.#run = null;
      session.setNowPlaying(null);
      // Something may have come into the queue while the last seconds were heard.
      this.#play();
      this.#planToLeave();
    }, async error => {
      // The bot may have been sent away, and that news comes a moment later.
      await this.clock.sleep(1);
      if (this.#run !== run || this.#session !== session) return;
      this.#run = null;
      this.log.error("The playing broke off", error);
      this.#hold();
      this.tell("The playing broke off because of a fault on my side. /resume goes on.");
      this.#planToLeave();
    });
  }

  /** @param {VoiceSession} session @param {AbortSignal} signal */
  async #stream(session, signal) {
    this.#pace = new Pace(this.clock);
    this.#from = 0;
    this.#before = null;
    if (this.#pauses.size) this.#pace.pause();
    const encoder = new Encoder(this.#samples(signal), { bitrate: this.config.bitrate });
    const end = () => { encoder.stop(); };
    signal.addEventListener("abort", end, { once: true });
    try {
      await session.play(encoder.sound, { nowPlaying: label(/** @type {Queued} */ (this.current)), signal });
      if (!signal.aborted) await encoder.finish();
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      signal.removeEventListener("abort", end);
      await encoder.stop();
      await this.#playing?.close();
      this.#playing = null;
    }
  }

  /**
   * The samples of one track after the other, not sooner than they are needed.
   * @param {AbortSignal} signal
   * @returns {AsyncGenerator<Float32Array, void, undefined>}
   */
  async *#samples(signal) {
    const pace = this.#pace;
    while (this.current && !signal.aborted) {
      const track = this.current;
      const opened = this.#take(track);
      this.#playing = opened;
      const end = () => { opened.close(); };
      signal.addEventListener("abort", end, { once: true });
      const from = pace.sent;
      /** @type {unknown} */
      let fault = null;
      try {
        const sound = await opened.sound;
        for await (const block of sound.samples()) {
          if (pace.sent === from) this.#begun(track, from);
          await pace.turn(signal);
          if (signal.aborted) return;
          this.#gain.apply(block);
          pace.send(block.length / channels / sampleRate);
          yield block;
          if (!this.#next && this.#nearEnd(track, pace.sent - from, sound)) this.#openNext();
        }
      } catch (error) { fault = error; }
      finally {
        signal.removeEventListener("abort", end);
        await opened.close();
      }
      if (signal.aborted) return;
      if (fault === null) this.#failures = 0;
      else if (this.#failed(track, fault, pace.sent - from)) return;
      this.#forward({ failed: fault !== null });
    }
  }

  /** @param {Queued} track @param {number} played @param {Sound} sound */
  #nearEnd(track, played, sound) {
    return track.seconds === null || track.live ? sound.fetched : track.seconds - played < ahead;
  }

  /** @param {Queued} track @param {number} from */
  #begun(track, from) {
    this.#from = from;
    this.#session?.setNowPlaying(label(track));
    // The first one was in the answer to the command.
    if (this.config.announce && this.#before) this.tell(`Playing ${named(track)}${track.by.name ? `, asked for by ${foreign(track.by.name, 40)}` : ""}.`);
  }

  /**
   * Says once what went wrong. True when it is time to give up.
   * @param {Queued} track @param {unknown} fault @param {number} played
   */
  #failed(track, fault, played) {
    this.log.warn(`A track of the source "${track.source}" ${played ? `broke off after ${length(played)}` : "could not be played"}`, fault);
    const why = fault instanceof Refusal ? ` ${fault.message}` : "";
    const said = played ? `${named(track)} broke off after ${length(played)}.${why}` : `I skipped ${named(track)}.${why || " It could not be played."}`;
    // One that was heard for a while does not count as the site or the network being down.
    this.#failures = played > 30 ? 0 : this.#failures + 1;
    if (this.#failures < failuresInARow) {
      this.tell(said);
      return false;
    }
    this.#forward({ failed: true });
    this.#hold();
    this.tell(`${said} That was the third in a row, so I stopped.${this.held.length ? " /resume goes on with the rest." : ""}`);
    return true;
  }

  // --- the queue ------------------------------------------------------------------------------------

  /** What `#forward` will choose. */
  get #upcoming() {
    if (this.loop === "track" && this.current) return this.current;
    return this.queue[0] ?? (this.loop === "queue" ? this.current : null);
  }

  /** The track that the listeners hear now, which for two seconds is still the one before the current one. */
  get #audible() { return this.#before && this.#pace.heard < this.#from ? this.#before : this.current; }

  /** Makes the next track the current one. @param {{ skipped?: boolean, failed?: boolean }} how */
  #forward({ skipped = false, failed = false }) {
    const done = this.current;
    this.#before = done;
    this.votes.clear();
    if (done && this.loop === "track" && !skipped && !failed) return;
    if (done && this.loop === "queue" && !failed) this.queue.push(done);
    this.current = this.queue.shift() ?? null;
    this.onChange();
  }

  /** What is left waits for /resume. */
  #hold() {
    this.held = [...(this.current ? [this.current] : []), ...this.queue, ...this.held];
    this.current = null;
    this.queue = [];
    this.#closeNext();
    this.onChange();
  }

  #queueChanged() {
    if (this.#next && this.#next.track !== this.#upcoming) this.#closeNext();
    this.onChange();
  }

  #openNext() {
    const track = this.#upcoming;
    if (track) this.#next = new Opened(track, this.open);
  }

  async #closeNext() {
    const next = this.#next;
    this.#next = null;
    await next?.close();
  }

  /** The track, which was opened ahead if all went as planned. @param {Queued} track */
  #take(track) {
    const next = this.#next;
    if (next?.track !== track) {
      this.#closeNext();
      return new Opened(track, this.open);
    }
    this.#next = null;
    return next;
  }

  // --- coming and going -----------------------------------------------------------------------------

  /** One change of the stream after the other. @template T @param {() => Promise<T>} work @returns {Promise<T>} */
  #alone(work) {
    const done = this.#last.then(work);
    this.#last = done.catch(() => {});
    return done;
  }

  /** Ends the stream and resolves when every program behind it is gone. */
  async #halt() {
    const run = this.#run;
    if (!run) return;
    this.#halting = true;
    this.#run = null;
    run.stop.abort();
    await run.done;
    this.#halting = false;
  }

  /** @param {VoiceSession} session */
  #enter(session) {
    this.#session = session;
    session.on("listeners", () => this.#listenersChanged());
    session.on("left", why => {
      if (this.#session !== session) return;
      this.#session = null;
      const reason = reasonOf(why);
      this.log.info(`The voice channel was left: ${reason}`);
      this.#alone(async () => {
        await this.#clear();
        // The server has removed the bot, so nobody will ask for the rest.
        if (reason === "revoked") this.held = [];
        this.onChange();
      });
    });
    this.#planToLeave();
  }

  async #part() {
    const session = this.#session;
    this.#session = null;
    this.#pauses.clear();
    this.#leaving?.abort();
    await this.#closeNext();
    await session?.leave();
  }

  async #clear() {
    await this.#closeNext();
    this.#hold();
    await this.#halt();
    await this.#part();
  }

  /** @param {"member" | "alone"} why @param {boolean} on */
  #pause(why, on) {
    const before = this.#pauses.size > 0;
    if (on) this.#pauses.add(why);
    else this.#pauses.delete(why);
    const now = this.#pauses.size > 0;
    if (now !== before) {
      if (now) this.#pace.pause();
      else this.#pace.resume();
      if (now) this.#session?.pause();
      else this.#session?.resume();
    }
    this.#planToLeave();
  }

  /** Nobody is played to: the track waits for somebody to come back. */
  #listenersChanged() { if (this.#session) this.#pause("alone", this.listeners === 0); }

  /** Leaves after a while without listeners, without music or in a pause. Each change starts the wait afresh. */
  #planToLeave() {
    this.#leaving?.abort();
    this.#leaving = null;
    if (!this.#session) return;
    const seconds = this.#pauses.has("alone") ? secondsAlone : !this.#run || this.paused ? this.config.leaveAfterMinutes * 60 : null;
    if (seconds === null) return;
    const leaving = new AbortController();
    this.#leaving = leaving;
    this.clock.sleep(seconds, leaving.signal).then(() => { if (!leaving.signal.aborted) this.leave(); });
  }
}

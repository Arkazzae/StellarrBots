// A voice channel for the tests: it takes what the design of @stellarr/sdk 0.7.1 takes, and keeps time as Stellarr
// does. It holds ten seconds of sound ahead and plays a packet every 20 ms, by a clock that can run faster.
import assert from "node:assert/strict";
import { duration, OggOpusReader } from "./ogg.js";

const ahead = 500;

/** The bot's clock, `speed` times as fast as the one on the wall. */
export const fastClock = speed => ({
  now: () => performance.now() / 1000 * speed,
  sleep: (seconds, signal) => new Promise(resolve => {
    if (signal?.aborted) return resolve();
    const end = () => { clearTimeout(timer); signal?.removeEventListener("abort", end); resolve(); };
    const timer = setTimeout(end, seconds * 1000 / speed);
    signal?.addEventListener("abort", end, { once: true });
  })
});

export class FakeVoice {
  /** Every session there was, the current one last. */
  sessions = [];
  /** The code of the next joins, such as "busy". @type {string | null} */
  refuse = null;

  constructor(clock) { this.clock = clock; }

  get session() { return this.sessions.at(-1); }

  join(channelId) {
    if (this.refuse) throw Object.assign(new Error(`the bot may not join: ${this.refuse}`), { code: this.refuse });
    if (this.session && !this.session.ended) {
      if (this.session.channelId !== channelId) throw Object.assign(new Error("the bot plays elsewhere"), { code: "busy" });
      return this.session;
    }
    this.sessions.push(new FakeSession(this.clock, channelId));
    return this.session;
  }
}

class FakeSession {
  listeners = 1;
  ended = false;
  paused = false;
  /** Packets as the listeners heard them. */
  heard = [];
  /** The titles that the channel showed. */
  titles = [];
  /** The seconds at which the sound broke off in the middle for lack of packets. */
  breaks = [];
  plays = 0;
  #buffer = [];
  #playing = null;
  #on = { left: [], listeners: [], drained: [] };
  #changed = () => {};
  #room = () => {};

  constructor(clock, channelId) {
    this.clock = clock;
    this.channelId = channelId;
    this.#run();
  }

  get seconds() { return this.heard.length / 50; }
  get title() { return this.titles.at(-1) ?? null; }

  async #run() {
    let due = this.clock.now();
    while (!this.ended) {
      const now = this.clock.now();
      if (this.paused || this.#buffer.length === 0) {
        if (!this.paused && this.#playing?.begun && !this.#playing.over) {
          this.breaks.push(this.seconds);
          this.#playing.begun = false;
          this.#playing.count = 0;
        }
        if (!this.paused && this.#playing?.over) this.#playing.done();
        await new Promise(resolve => { this.#changed = resolve; });
        due = Math.max(due, this.clock.now());
        continue;
      }
      while (this.#buffer.length && due <= now) {
        this.heard.push(this.#buffer.shift());
        // The first packets come one by one, and with a fast clock that looks like a break.
        if (this.#playing) this.#playing.begun = ++this.#playing.count > 25;
        due += 0.02;
      }
      this.#room();
      if (this.#buffer.length) await this.clock.sleep(0.05);
    }
  }

  async play(source, { nowPlaying, signal } = {}) {
    assert.ok(!this.ended, "nothing is played after the end of a session");
    assert.equal(this.#playing, null, "one sound after the other");
    signal?.throwIfAborted();
    this.plays++;
    if (nowPlaying !== undefined) this.setNowPlaying(nowPlaying);
    const reader = new OggOpusReader();
    const playing = { count: 0, begun: false, over: false };
    const done = new Promise((resolve, reject) => { Object.assign(playing, { done: resolve, fail: reject }); });
    done.catch(() => {});
    this.#playing = playing;
    const abort = () => {
      this.#buffer.length = 0;
      playing.fail(signal.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
    const feed = async () => {
      for await (const bytes of source) {
        for (const packet of reader.push(bytes)) {
          assert.equal(duration(packet), 20);
          assert.ok(packet.length <= 1275);
          while (this.#buffer.length >= ahead && this.#playing === playing) await new Promise(resolve => { this.#room = resolve; });
          if (this.#playing !== playing) return;
          this.#buffer.push(packet);
          this.#changed();
        }
        if (this.#playing !== playing) return;
      }
      assert.ok(reader.ended, "the sound ends with a whole last page");
      playing.over = true;
      this.#changed();
    };
    try { await Promise.race([Promise.all([feed(), done]), done.then(() => new Promise(() => {}))]); }
    finally {
      signal?.removeEventListener("abort", abort);
      this.#playing = null;
      this.#room();
    }
  }

  pause() { this.paused = true; }
  resume() { this.paused = false; this.#changed(); }

  setNowPlaying(text) {
    if (this.ended) return;
    assert.ok(text === null || (text.length >= 1 && text.length <= 128), "a title has 1 to 128 units");
    if (text !== this.title) this.titles.push(text);
  }

  on(event, listener) { this.#on[event].push(listener); }

  async leave() { this.end("left"); }

  /** Ends the session as the instance does, for example with "kicked". */
  end(reason) {
    if (this.ended) return;
    this.ended = true;
    this.#buffer.length = 0;
    this.#changed();
    this.#playing?.fail(new Error(`the session has ended: ${reason}`));
    for (const listener of this.#on.left) listener(reason);
  }

  /** People come and go. */
  setListeners(count) {
    this.listeners = count;
    for (const listener of this.#on.listeners) listener(count);
  }
}

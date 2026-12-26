// The words: what members can ask for, and what they are told.
import { Refusal } from "./refusal.js";
import { realClock } from "./sound/pace.js";
import { join, messageOf, refuse, voiceOf } from "./stellarr.js";
import { counted, fit, foreign, length, messageLimit, named, shorten } from "./text.js";

/**
 * @typedef {import("./stellarr.js").Call} Call
 * @typedef {import("./player.js").Player} Player
 * @typedef {import("./player.js").Member} Member
 * @typedef {import("./player.js").Queued} Queued
 */

/** Stellarr waits 15 seconds for an answer. What takes longer than this goes on behind it. */
const patience = 6;
/** The bot can come to a voice channel until 60 seconds after its answer. */
const longest = 50;

const listed = 10;

/** How many links of one member are looked at together, and how many of all members. */
const atOnce = { member: 2, all: 6 };

const nothing = "Nothing is playing.";

/**
 * @param {object} options
 * @param {{ of: (installationId: string) => Player, playing: () => number }} options.players
 * @param {Pick<import("./sources/index.js").Sources, "resolve">} options.sources
 * @param {import("./config.js").Config} options.config
 * @param {import("./log.js").Log} options.log
 * @param {string} options.id The bot's id, which people write after the @.
 * @param {import("./sound/pace.js").Clock} [options.clock]
 * @param {(call: Call, text: string) => void} options.tell Says something in the channel of a call that was answered already.
 */
export function createCommands({ players, sources, config, log, id, tell, clock = realClock }) {
  const { limits } = config;
  /** @type {Map<string, number>} */
  const looking = new Map();

  /** The tracks that wait, also those from before a restart. @param {Player} player @returns {Queued[]} */
  const waiting = player => [...player.queue, ...player.held];

  /** @param {string} channel @param {Player} player */
  async function sameChannel(channel, player) {
    if (!player.joined || player.channel === channel) return;
    if (player.current && player.listeners > 0) throw new Refusal("I am playing in another voice channel of this server. Join it, or ask again later.");
    // Nobody listens there, so nobody loses anything.
    await player.leave();
  }

  /** @param {Player} player @param {Member} by @param {import("./sources/index.js").Track[]} tracks */
  function room(player, by, tracks) {
    const queued = waiting(player);
    const ofQueue = limits.queue - queued.length;
    const ofMember = limits.perMember - queued.filter(track => track.by.id === by.id).length;
    if (ofQueue <= 0) throw new Refusal(`The queue is full. It holds ${counted(limits.queue, "track")}.`);
    if (ofMember <= 0) throw new Refusal(`You have ${counted(limits.perMember, "track")} in the queue, which is the most for one member.`);
    // An MP3 of four minutes may say 4:00.03, so a second more is no fault.
    const short = tracks.filter(({ seconds }) => (seconds ?? 0) < limits.minutes * 60 + 1);
    if (short.length === 0) throw new Refusal(`That is longer than ${length(limits.minutes * 60)}, which is the most I play.`);
    const taken = short.slice(0, Math.min(ofQueue, ofMember));
    const notes = [];
    if (taken.length < short.length) notes.push(`Only ${taken.length} fit into the queue.`);
    if (short.length < tracks.length) notes.push(`${counted(tracks.length - short.length, "track is", "tracks are")} longer than ${length(limits.minutes * 60)} and left out.`);
    return { taken: taken.map(track => ({ ...track, by })), notes };
  }

  /**
   * Finds what somebody wants to hear and puts it into the queue. Resolves with what to say about it.
   * @param {Call} call @param {Member} by @param {string} what @param {string} channel
   */
  async function find(call, by, what, channel) {
    const { tracks, note } = await sources.resolve(what, { signal: AbortSignal.timeout(longest * 1000) });
    const player = players.of(call.installationId);
    await sameChannel(channel, player);
    if (!player.joined && players.playing() >= limits.servers) throw new Refusal("I am playing on as many servers as I can. Try again later.");
    const { taken, notes } = room(player, by, tracks);
    const { place, wait } = await player.add(taken, () => join(call));
    if (note) notes.unshift(foreign(note, 800));
    if (player.held.length) notes.push(`${counted(player.held.length, "track")} from before still ${player.held.length === 1 ? "waits" : "wait"}: /resume.`);
    const [first] = taken;
    const when = wait === null ? "" : `, in about ${length(wait)}`;
    const said = taken.length === 1
      ? place === 0 ? `Playing ${named(first)}.` : `Added ${named(first)} at place ${place}${when}.`
      : `Added ${counted(taken.length, "track")}${total(taken)} from place ${Math.max(place, 1)}${when}. ${place === 0 ? "Playing" : "The first is"} ${named(first)}.`;
    return [said, ...notes].join(" ");
  }

  /** ", 1:02:03 in all" @param {Queued[]} tracks */
  const total = tracks => (tracks.some(({ seconds }) => seconds === null) ? "" : `, ${length(tracks.reduce((sum, { seconds }) => sum + (seconds ?? 0), 0))} in all,`);

  /** @param {unknown} error */
  const sentence = error => {
    if (error instanceof Refusal) {
      if (error.cause) log.warn(error.message, error.cause);
      return error.message;
    }
    if (error instanceof Error && error.name === "TimeoutError") return "That took too long, so I gave up.";
    log.error("A command failed", error);
    return "Something went wrong, and my log has the details.";
  };

  /** Runs a command, with a Refusal as an answer to the member alone. @param {() => Promise<string>} work */
  const answer = async work => {
    try { return shorten(await work(), messageLimit); }
    catch (error) { return refuse(sentence(error)); }
  };

  /** @param {Call} call @param {Member} by @param {string} what */
  const play = (call, by, what) => answer(async () => {
    const channel = voiceOf(call);
    if (!channel) throw new Refusal("Join a voice channel first, then call me from there.");
    const player = players.of(call.installationId);
    await sameChannel(channel, player);
    // Before anything is fetched: a member without room has nothing to look for.
    room(player, by, [{ source: "", ref: "", title: "", artist: null, seconds: null }]);
    const key = `${call.installationId} ${by.id}`;
    if ((looking.get(key) ?? 0) >= atOnce.member) throw new Refusal("I am still looking for what you asked for before.");
    if ([...looking.values()].reduce((sum, count) => sum + count, 0) >= atOnce.all) throw new Refusal("Too many are asking at once. Try again in a moment.");
    looking.set(key, (looking.get(key) ?? 0) + 1);

    const found = find(call, by, what, channel).finally(() => {
      const left = (looking.get(key) ?? 1) - 1;
      if (left) looking.set(key, left);
      else looking.delete(key);
    });
    const answered = new AbortController();
    const said = await Promise.race([found, clock.sleep(patience, answered.signal)]).finally(() => answered.abort());
    if (typeof said === "string") return said;
    found.then(text => tell(call, text), error => tell(call, `${foreign(what, 100)}: ${foreign(sentence(error), 400)}`));
    return `Looking for ${foreign(what, 200)} …`;
  });

  /**
   * The player, for a member who sits with it.
   * @param {Call} call
   * @param {{ playing?: boolean }} [options] `playing`: there has to be a track.
   */
  function here(call, { playing = true } = {}) {
    const player = players.of(call.installationId);
    if (!player.joined || (playing && !player.current)) throw new Refusal(nothing);
    if (voiceOf(call) !== player.channel) throw new Refusal("Only members of the voice channel where I play can do that.");
    return player;
  }

  /**
   * Whether a member may end these tracks: always, or with "skip": "vote" for tracks of their own and otherwise
   * together with others. Returns null when it is allowed, or what the vote looks like now.
   * @param {Player} player @param {string} member @param {Queued[]} tracks
   */
  function vote(player, member, tracks) {
    if (config.skip === "anyone" || tracks.every(track => track.by.id === member)) return null;
    const needed = Math.floor(player.listeners / 2) + 1;
    player.votes.add(member);
    return player.votes.size >= needed ? null : `${player.votes.size} of ${needed} votes`;
  }

  /** @param {Queued} track @param {string} member */
  const askedBy = ({ by }, member) => (by.id === member ? ", asked for by you" : by.name ? `, asked for by ${foreign(by.name, 40)}` : "");

  /** @param {Player} player @param {string} member */
  function list(player, member) {
    const { current, queue, held } = player;
    const lines = [];
    if (current) {
      const at = current.seconds === null ? "" : `, at ${length(Math.min(player.position, current.seconds))}`;
      lines.push(`${player.paused ? "Paused" : "Playing"}: ${named(current)}${at}${askedBy(current, member)}`);
    }
    lines.push(...queue.slice(0, listed).map((track, at) => `${at + 1}. ${named(track)}${askedBy(track, member)}`));
    if (queue.length > listed) lines.push(`… and ${queue.length - listed} more`);
    if (held.length) lines.push(`From before: ${counted(held.length, "track")}, first ${named(held[0])}. /resume plays them, /stop forgets them.`);
    if (lines.length === 0) return "The queue is empty.";
    const settings = [player.volume === 100 ? "" : `volume ${player.volume}%`, player.loop === "off" ? "" : `loop ${player.loop}`].filter(Boolean);
    if (settings.length) lines.push(`(${settings.join(", ")})`);
    return fit(lines, "… and more");
  }

  /** @type {Record<string, (call: import("@stellarr/sdk/bots").CommandContext) => Promise<string | import("@stellarr/sdk/bots").Decline>>} */
  const commands = {
    play: call => play(call, { id: call.actorId, name: null }, String(call.args.what)),

    skip: call => answer(async () => {
      const player = here(call);
      const { current } = player;
      const open = vote(player, call.actorId, current ? [current] : []);
      if (open) return `${open} to skip ${named(/** @type {Queued} */ (current))}.`;
      const done = await player.skip();
      if (!done) throw new Refusal(nothing);
      return `Skipped ${named(done.skipped)}. ${done.next ? `Next is ${named(done.next)}.` : "The queue is empty."}`;
    }),

    pause: call => answer(async () => {
      if (!here(call).pause()) throw new Refusal("It is paused already. /resume goes on.");
      return "Paused.";
    }),

    resume: call => answer(async () => {
      const channel = voiceOf(call);
      if (!channel) throw new Refusal("Join a voice channel first, then call me from there.");
      const player = players.of(call.installationId);
      if (player.joined && player.current) here(call);
      else await sameChannel(channel, player);
      const track = await player.resume(() => join(call));
      if (!track) throw new Refusal(player.current ? "It is playing already." : "There is nothing to go on with.");
      return `Going on with ${named(track)}.`;
    }),

    stop: call => answer(async () => {
      const player = players.of(call.installationId);
      if (!player.joined && player.held.length === 0) throw new Refusal(nothing);
      if (player.joined) here(call, { playing: false });
      else if (!voiceOf(call)) throw new Refusal("Join a voice channel first, then call me from there.");
      const open = vote(player, call.actorId, [...(player.current ? [player.current] : []), ...waiting(player)]);
      if (open) return `${open} to stop.`;
      await player.stop();
      return "Stopped, and the queue is empty.";
    }),

    queue: call => answer(async () => list(players.of(call.installationId), call.actorId)),

    remove: call => answer(async () => {
      const player = here(call);
      const number = Number(call.args.number);
      const track = player.queue[number - 1];
      if (!track) throw new Refusal(player.queue.length ? `There is no number ${call.args.number}. The queue goes from 1 to ${player.queue.length}.` : "The queue is empty.");
      if (config.skip === "vote" && track.by.id !== call.actorId) throw new Refusal("Only the member who asked for it can remove it.");
      return `Removed ${named(/** @type {Queued} */ (player.remove(number)))}.`;
    }),

    volume: call => answer(async () => {
      const percent = Number(call.args.percent);
      if (percent < 1 || percent > 150) throw new Refusal("The volume goes from 1 to 150.");
      here(call).setVolume(percent);
      return `Volume ${percent}%.`;
    }),

    loop: call => answer(async () => {
      const mode = String(call.args.mode).toLowerCase();
      if (mode !== "off" && mode !== "track" && mode !== "queue") throw new Refusal("Choose off, track or queue.");
      here(call).setLoop(mode);
      return { off: "Every track plays once.", track: "The current track repeats until somebody skips it.", queue: "The queue repeats from the start when it ends." }[mode];
    }),

    shuffle: call => answer(async () => {
      const player = here(call);
      if (player.queue.length < 2) throw new Refusal("There is nothing to shuffle.");
      player.shuffle();
      return `Shuffled ${counted(player.queue.length, "track")}. Next is ${named(player.queue[0])}.`;
    })
  };

  /** A message that names the bot, or a reply to it: the same as /play with what is in it. @param {import("@stellarr/sdk/bots").Call} call */
  const onCall = async call => {
    const { text, name } = await messageOf(call, id);
    if (!text) return refuse(`Write a link or a few words after @${id}, and I play it in your voice channel.`);
    return play(call, { id: call.actorId, name }, text.replace(/^play\s+(?=\S)/i, "").slice(0, 500));
  };

  return { commands, onCall };
}

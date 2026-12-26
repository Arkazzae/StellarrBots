// What the people in the voice channel hear, from the command to the packets.
import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { listen, writeOgg } from "./helpers/ogg.js";
import { temporary, tone } from "./helpers/tones.js";
import { until, World } from "./helpers/world.js";

/** A library of tones by name: { "One.wav": [hz, seconds] }. */
async function world(t, tones, options = {}) {
  const folder = await temporary(t);
  for (const [name, [hz, seconds]] of Object.entries(tones)) tone(folder, name, { hz, seconds });
  const made = await World.create(t, { ...options, config: { library: { folder }, loudness: false, ...options.config } });
  made.music = folder;
  await made.start();
  await until(() => made.lines.join("").includes("tracks,") || made.lines.join("").includes("track,"), "the library");
  return made;
}

const near = (found, wanted, by) => assert.ok(Math.abs(found - wanted) <= by, `${found} is not near ${wanted}`);

test("one track follows the other without a gap, and the channel shows each title", async t => {
  const w = await world(t, { "One.wav": [440, 6], "Two.flac": [660, 25], "Three.mp3": [880, 6] });
  assert.equal(await w.play("one"), "Playing **One** (0:06).");
  assert.match(await w.play("two"), /^Added \*\*Two\*\* \(0:25\) at place 1, in about 0:0\d\.$/);
  assert.match(await w.play("three"), /^Added \*\*Three\*\* \(0:06\) at place 2, in about 0:(2|3)\d\.$/);
  await w.silent();
  assert.deepEqual(w.session.titles, ["One", "Two", "Three", null]);
  assert.deepEqual([w.session.plays, w.session.breaks], [1, []]);
  near(w.session.seconds, 37, 0.1);
  const heard = w.tones(440, 660, 880);
  assert.deepEqual(heard.map(([hz]) => hz), [440, 660, 880]);
  heard.forEach(([, seconds], at) => near(seconds, [6, 25, 6][at], 0.2));
});

test("a skip ends the sound at once and goes on with the next track", async t => {
  const w = await world(t, { "One.wav": [440, 60], "Two.wav": [660, 3] });
  await w.play("one");
  await w.play("two");
  await w.heard(3);
  const before = w.session.seconds;
  assert.equal(await w.command("skip"), "Skipped **One** (1:00). Next is **Two** (0:03).");
  await w.silent();
  const [[, first], [second]] = w.tones(440, 660);
  assert.ok(first < before + 1.5, `${first} after ${before}`);
  assert.equal(second, 660);
  assert.equal(await w.command("skip"), "(Nothing is playing.)");
  await w.play("one");
  assert.equal(await w.command("skip"), "Skipped **One** (1:00). The queue is empty.");
  assert.equal(w.session.title, null);
});

test("a new volume is heard within three seconds, without a new start", async t => {
  const w = await world(t, { "One.wav": [440, 20] });
  await w.play("one");
  await w.heard(4);
  const at = w.session.seconds;
  assert.equal(await w.command("volume", { percent: 50 }), "Volume 50%.");
  await w.silent();
  assert.deepEqual([w.session.plays, w.session.breaks], [1, []]);
  near(w.session.seconds, 20, 0.1);
  const levels = listen(writeOgg(w.session.heard), [440]).map(({ level }) => level);
  near(levels[Math.floor(at * 10) - 5], 0.25, 0.03);
  near(levels[Math.ceil(at * 10) + 30], 0.0625, 0.01);
  assert.equal(await w.command("queue"), "The queue is empty.");
  // It stays for the next track.
  await w.play("one");
  await w.heard(22);
  assert.match(await w.command("queue"), /\n\(volume 50%\)$/);
});

test("a pause holds the sound where it is", async t => {
  const w = await world(t, { "One.wav": [440, 8] });
  await w.play("one");
  await w.heard(2);
  assert.equal(await w.command("pause"), "Paused.");
  assert.equal(await w.command("pause"), "(It is paused already. /resume goes on.)");
  const { seconds } = w.session;
  await w.clock.sleep(12);
  assert.equal(w.session.seconds, seconds);
  assert.match(await w.command("queue"), /^Paused: \*\*One\*\* \(0:08\), at 0:02, asked for by you$/);
  assert.equal(await w.command("resume"), "Going on with **One** (0:08).");
  assert.equal(await w.command("resume"), "(It is playing already.)");
  await w.silent();
  near(w.session.seconds, 8, 0.1);
  assert.deepEqual([w.session.plays, w.session.breaks], [1, []]);
});

test("a track repeats, or the queue does", async t => {
  const w = await world(t, { "One.wav": [440, 3], "Two.wav": [660, 3] });
  await w.play("one");
  assert.equal(await w.command("loop", { mode: "Track" }), "The current track repeats until somebody skips it.");
  await w.play("two");
  await w.heard(8);
  assert.equal(await w.command("loop", { mode: "queue" }), "The queue repeats from the start when it ends.");
  await w.heard(22);
  assert.equal(await w.command("loop", { mode: "sometimes" }), "(Choose off, track or queue.)");
  assert.equal(await w.command("loop", { mode: "off" }), "Every track plays once.");
  await w.silent();
  const heard = w.tones(440, 660);
  assert.ok(heard[0][1] >= 8.5, JSON.stringify(heard));
  assert.deepEqual(heard.slice(1, 5).map(([hz, seconds]) => [hz, Math.round(seconds)]), [[660, 3], [440, 3], [660, 3], [440, 3]]);
  assert.deepEqual([w.session.plays, w.session.breaks], [1, []]);
});

test("a track that breaks is named once and skipped, and the next one plays", async t => {
  const w = await world(t, { "One.wav": [440, 4], "Two.wav": [550, 4], "Three.wav": [660, 4] });
  await w.play("one");
  await w.play("two");
  await w.play("three");
  // It was there when somebody asked for it, and is no sound when its turn comes.
  await writeFile(join(w.music, "Two.wav"), "no sound");
  await w.silent();
  assert.deepEqual(w.tones(440, 550, 660).map(([hz]) => hz), [440, 660]);
  assert.deepEqual(w.posted, ["I skipped **Two** (0:04). There is no sound in it that I can read."]);
});

test("after three failures in a row the bot stops and keeps the rest", async t => {
  const w = await world(t, { "One.wav": [440, 2], "Two.wav": [550, 2] });
  await w.play("one");
  for (let i = 0; i < 4; i++) await w.play("two");
  await rm(join(w.music, "Two.wav"));
  await until(() => w.posted.length === 3, "three messages");
  assert.match(w.posted[2], /^I skipped \*\*Two\*\* .* That was the third in a row, so I stopped\. \/resume goes on with the rest\.$/);
  await w.silent();
  assert.match(await w.command("queue"), /^From before: 1 track, first \*\*Two\*\* \(0:02\)\. \/resume plays them, \/stop forgets them\.$/);
  tone(w.music, "Two.wav", { hz: 550, seconds: 2 });
  assert.equal(await w.command("resume"), "Going on with **Two** (0:02).");
  await until(() => w.session.titles.length >= 4 && w.session.title === null, "the end");
  assert.deepEqual(w.tones(440, 550).map(([hz]) => hz), [440, 550]);
});

test("the bot leaves when it is not needed, and comes back", async t => {
  const w = await world(t, { "One.wav": [440, 30], "Two.wav": [660, 2] }, { speed: 40, config: { leaveAfterMinutes: 1 } });
  await w.play("two");
  await w.silent();
  await w.clock.sleep(30);
  assert.equal(w.session.ended, false);
  await until(() => w.session.ended, "the bot leaving");
  assert.equal(await w.command("queue"), "The queue is empty.");

  await w.play("one");
  await w.play("two");
  await w.heard(2);
  w.session.setListeners(0);
  const { seconds } = w.session;
  await w.clock.sleep(20);
  near(w.session.seconds, seconds, 3);
  w.session.setListeners(1);
  await w.heard(seconds + 5);
  w.session.setListeners(0);
  await until(() => w.session.ended, "the bot leaving");
  assert.match(await w.command("queue"), /^From before: 2 tracks, first \*\*One\*\*/);
  assert.equal(await w.command("resume"), "Going on with **One** (0:30).");
  assert.equal(w.voice.sessions.length, 3);
  assert.equal(await w.command("stop"), "Stopped, and the queue is empty.");
  assert.ok(w.session.ended);
  assert.equal(await w.command("stop"), "(Nothing is playing.)");
});

test("a bot that is sent away keeps the queue, unless the server has removed it", async t => {
  const w = await world(t, { "One.wav": [440, 30], "Two.wav": [660, 2] });
  await w.play("one");
  await w.play("two");
  await w.heard(1);
  w.session.end("kicked");
  await until(async () => /^From before: 2 tracks/.test(await w.command("queue")), "the queue");
  assert.deepEqual(w.posted, []);
  assert.equal(await w.play("two"), "Playing **Two** (0:02). 2 tracks from before still wait: /resume.");
  await w.heard(1);
  w.session.end("revoked");
  await until(async () => await w.command("queue") === "The queue is empty.", "the end of the queue");
});

test("a restart keeps the queue and goes on only when somebody asks", async t => {
  const w = await world(t, { "One.wav": [440, 30], "Two.wav": [660, 2] });
  await w.play("one");
  await w.play("two", { by: "ben" });
  await w.command("volume", { percent: 50 });
  await w.heard(1);
  await w.stop();
  assert.ok(w.voice.sessions[0].ended);
  const state = JSON.parse(await readFile(join(w.folder, "data", "state.json"), "utf8"));
  const [saved] = Object.values(state.servers);
  assert.deepEqual([saved.tracks.map(({ title }) => title), saved.volume], [["One", "Two"], 50]);

  await w.start();
  await w.clock.sleep(5);
  assert.equal(w.voice.sessions.length, 1);
  assert.equal(await w.command("resume", {}, { sits: null }), "(Join a voice channel first, then call me from there.)");
  assert.equal(await w.command("resume"), "Going on with **One** (0:30).");
  assert.match(await w.command("queue"), /^Playing: \*\*One\*\* .*\n1\. \*\*Two\*\* \(0:02\)\n\(volume 50%\)$/);
});

test("the published SDK takes a mention, streams the library tone and leaves on stop", async t => {
  const folder = await temporary(t);
  tone(folder, "Signal.wav", { hz: 523, seconds: 4 });
  const w = await World.create(t, { config: { library: { folder }, loudness: false } });
  await w.start({ realVoice: true });
  await until(() => w.lines.join("").includes("Library: 1 track"), "the library");
  const { voice } = w.instance;
  const reply = await w.instance.say({ text: "@music Signal", voice: true });
  assert.match(reply.text, /Playing \*\*Signal\*\*/);
  await until(() => voice.joined && voice.nowPlaying === "Signal", "the track title");
  assert.equal(await voice.advance(1000), 1000, w.lines.join("\n"));
  assert.equal(voice.packets.length, 50);
  await w.instance.invoke("stop", {}, { voice: true });
  await until(() => !voice.joined, "the bot to leave");
});

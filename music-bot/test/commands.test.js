// What members can ask for and what they are told: the answers, the limits and the votes.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { decline } from "@stellarr/sdk/bots";
import { createCommands } from "../src/commands.js";
import { parseConfig } from "../src/config.js";
import { temporary, tone } from "./helpers/tones.js";
import { web } from "./helpers/web.js";
import { until, World } from "./helpers/world.js";

async function world(t, { names = ["One", "Two", "Three"], seconds = 60, config = {}, ...options } = {}) {
  const folder = await temporary(t);
  for (const name of names) tone(folder, `${name}.mp3`, { seconds });
  const made = await World.create(t, { ...options, config: { library: { folder }, ...config } });
  await made.start();
  await until(() => /library has \d|tracks?, \d+ new/.test(made.lines.join("")), "the library");
  return made;
}

test("somebody outside a voice channel is told to join one, and one from another channel is not heard", async t => {
  const w = await world(t);
  assert.equal(await w.play("one", { sits: null }), "(Join a voice channel first, then call me from there.)");
  for (const name of ["skip", "pause", "shuffle"]) assert.equal(await w.command(name), "(Nothing is playing.)");
  assert.equal(await w.command("resume"), "(There is nothing to go on with.)");
  assert.equal(await w.command("queue"), "The queue is empty.");
  assert.equal(await w.play("one"), "Playing **One** (1:00).");
  const elsewhere = { by: "ben", sits: "kitchen" };
  assert.equal(await w.play("two", elsewhere), "(I am playing in another voice channel of this server. Join it, or ask again later.)");
  for (const [name, args] of [["skip"], ["pause"], ["stop"], ["volume", { percent: 10 }], ["remove", { number: 1 }], ["loop", { mode: "track" }]])
    assert.equal(await w.command(name, args, elsewhere), "(Only members of the voice channel where I play can do that.)", name);
  // A moderator moves the bot, and it listens to the people there. Then it is moved back.
  w.session.channelId = "kitchen";
  assert.equal(await w.command("volume", { percent: 90 }, elsewhere), "Volume 90%.");
  assert.match(await w.command("pause"), /^\(Only members/);
  w.session.channelId = "lounge";
  // Nobody is left there, so the bot may come.
  w.session.setListeners(0);
  assert.equal(await w.play("two", elsewhere), "Playing **Two** (1:00). 1 track from before still waits: /resume.");
  assert.deepEqual(w.voice.sessions.map(({ channelId, ended }) => [channelId, ended]), [["lounge", true], ["kitchen", false]]);
});

test("a voice channel that does not let the bot in is named as the reason", async t => {
  const w = await world(t);
  for (const [code, words] of [["busy", /Another bot is playing/], ["channel_full", /is full/], ["not_permitted", /may not play/], ["unavailable", /do not work/], ["rate_limited", /too often/], ["something_new", /could not join/]]) {
    w.voice.refuse = code;
    assert.match(await w.play("one"), words, code);
  }
  w.voice.refuse = null;
  assert.equal(await w.command("queue"), "The queue is empty.");
  assert.equal(await w.play("one"), "Playing **One** (1:00).");
});

test("the queue is shown, shuffled and shortened", async t => {
  const w = await world(t, { names: ["One", "Two", "Three", "Four"] });
  await w.play("one");
  assert.equal(await w.command("shuffle"), "(There is nothing to shuffle.)");
  assert.equal(await w.play("two", { by: "ben" }), "Added **Two** (1:00) at place 1, in about 1:00.");
  assert.equal(await w.say("@music three", { by: "cleo", name: "Cleo *C*" }), "Added **Three** (1:00) at place 2, in about 2:00.");
  assert.match(await w.command("queue"), /^Playing: \*\*One\*\* \(1:00\), at 0:0\d, asked for by you\n1\. \*\*Two\*\* \(1:00\)\n2\. \*\*Three\*\* \(1:00\), asked for by Cleo \\\*C\\\*$/);
  assert.equal(await w.command("remove", { number: 3 }), "(There is no number 3. The queue goes from 1 to 2.)");
  assert.equal(await w.command("remove", { number: 0 }), "(There is no number 0. The queue goes from 1 to 2.)");
  assert.match(await w.command("shuffle"), /^Shuffled 2 tracks\. Next is \*\*(Two|Three)\*\* \(1:00\)\.$/);
  assert.match(await w.command("remove", { number: 2 }), /^Removed \*\*(Two|Three)\*\* \(1:00\)\.$/);
  assert.match(await w.command("remove", { number: 1 }), /^Removed/);
  assert.equal(await w.command("remove", { number: 1 }), "(The queue is empty.)");
  for (let i = 0; i < 12; i++) await w.play("four");
  assert.match(await w.command("queue"), /\n10\. \*\*Four\*\* .*\n… and 2 more$/);
  for (const percent of [0, 151, -5]) assert.equal(await w.command("volume", { percent }), "(The volume goes from 1 to 150.)");
  assert.equal(await w.command("volume", { percent: 150 }), "Volume 150%.");
});

test("one member cannot fill the queue, and long tracks are left out", async t => {
  const w = await world(t, { config: { limits: { queue: 3, perMember: 2, minutes: 1 } } });
  for (const answer of [/^Playing/, /place 1/, /place 2/]) assert.match(await w.play("one"), answer);
  assert.equal(await w.play("one"), "(You have 2 tracks in the queue, which is the most for one member.)");
  assert.match(await w.play("one", { by: "ben" }), /place 3/);
  assert.equal(await w.play("one", { by: "cleo" }), "(The queue is full. It holds 3 tracks.)");
  await w.command("stop");
  const long = await world(t, { seconds: 90, config: { limits: { minutes: 1 } } });
  assert.equal(await long.play("one"), "(That is longer than 1:00, which is the most I play.)");
  assert.equal(long.voice.sessions.length, 0);
});

test("a vote decides about the tracks of others when the operator wants it", async t => {
  const w = await world(t, { config: { skip: "vote" } });
  const [ben, cleo] = [{ by: "ben" }, { by: "cleo" }];
  await w.play("one");
  await w.play("two", ben);
  await w.play("three", ben);
  w.session.setListeners(4);
  assert.equal(await w.command("skip", {}, ben), "1 of 3 votes to skip **One** (1:00).");
  assert.equal(await w.command("skip", {}, ben), "1 of 3 votes to skip **One** (1:00).");
  assert.equal(await w.command("remove", { number: 1 }, cleo), "(Only the member who asked for it can remove it.)");
  assert.match(await w.command("skip", {}, cleo), /^2 of 3/);
  assert.match(await w.command("skip", {}, { by: "dora" }), /^Skipped \*\*One\*\*/);
  // The votes for one track do not count for the next, and one's own track needs none.
  assert.match(await w.command("skip", {}, cleo), /^1 of 3 votes to skip \*\*Two\*\*/);
  assert.match(await w.command("skip", {}, ben), /^Skipped \*\*Two\*\*/);
  assert.match(await w.command("stop", {}, cleo), /^1 of 3 votes to stop/);
  assert.equal(await w.command("stop", {}, ben), "Stopped, and the queue is empty.");
});

test("what takes long is answered at once, and what became of it follows in the channel", async t => {
  const w = await world(t, { config: { links: { trustedHosts: [] } }, speed: 10 });
  await w.stop();
  const slow = (type, body) => (_request, response) => setTimeout(() => response.writeHead(200, { "Content-Type": type, "Content-Length": body.length }).end(body), 1500);
  const song = await readFile(tone(await temporary(t), "a.mp3", { seconds: 5, tags: { title: "Late [one](https://evil.example)", artist: "Example" } }));
  const site = await web(t, { "/slow.mp3": slow("audio/mpeg", song), "/page.mp3": slow("text/html", "<p>hello</p>") });
  w.config = { ...w.config, links: { trustedHosts: [site.host] } };
  await w.start();
  assert.match(await w.play(`${site.url}/slow.mp3`), /^Looking for http\\:\/\/127\.0\.0\.1:\d+\/slow\.mp3 …$/);
  await until(() => w.posted.length === 1, "the answer that follows");
  assert.equal(w.posted[0], "Playing **Late \\[one\\](https\\://evil.example)** by Example (0:05).");
  assert.equal(w.session.title, "Example - Late [one](https://evil.example)");
  assert.match(await w.play(`${site.url}/page.mp3`), /^Looking for/);
  await until(() => w.posted.length === 2, "the refusal that follows");
  assert.match(w.posted[1], /: This link leads to a web page\. I need one that leads to the sound itself\.$/);
  // One member can ask for two at once and no more.
  const asked = await Promise.all([1, 2, 3].map(() => w.play(`${site.url}/slow.mp3`)));
  assert.equal(asked.filter(text => text === "(I am still looking for what you asked for before.)").length, 1);
  // Nobody has chosen a channel for the bot's own messages: it is said with the next answer.
  await until(() => w.posted.length === 4, "both");
  w.instance.allow([]);
  assert.match(await w.play(`${site.url}/page.mp3`), /^Looking for/);
  await until(async () => /web page.*\n/.test(await w.command("queue")), "the note");
  assert.equal(w.posted.length, 4);
});

test("new tracks are announced when the operator wants it", async t => {
  const w = await world(t, { seconds: 2, config: { announce: true } });
  await w.play("one");
  await w.say("@music two", { name: "Ada" });
  await w.silent();
  assert.deepEqual(w.posted, ["Playing **Two** (0:02), asked for by Ada."]);
});

test("the bot plays on so many servers and no more", async () => {
  const config = parseConfig({ limits: { servers: 2 } });
  const player = { joined: false, queue: [], held: [] };
  const sources = { resolve: async () => ({ tracks: [{ source: "link", ref: "", title: "One", artist: null, seconds: 1 }] }) };
  const { commands } = createCommands({ config, sources, id: "music", log: {}, tell() {}, players: { of: () => player, playing: () => 2 } });
  assert.deepEqual(await commands.play({ installationId: "i1", channelId: "c1", actorId: "ada", voice: { channelId: "v1" }, args: { what: "one" } }),
    decline("I am playing on as many servers as I can. Try again later."));
});

test("a message to the bot is a request like /play", async t => {
  const w = await world(t);
  assert.equal(await w.say("Hey @Music, one", { sits: null }), "(Join a voice channel first, then call me from there.)");
  assert.equal(await w.say("@music"), "(Write a link or a few words after @music, and I play it in your voice channel.)");
  assert.equal(await w.say("@music: two"), "Playing **Two** (1:00).");
  assert.match(await w.say("@music play one"), /^Added \*\*One\*\*/);
  assert.equal(await w.say("this <https://127.0.0.1/a.mp3> is great, @music!"), "(This link leads into a private network, where I do not go.)");
});

test("nothing that somebody writes becomes an option, a file or a fault", async t => {
  const w = await world(t);
  for (const what of ["file:///etc/passwd", "http://127.0.0.1/a.mp3", "https://127.0.0.1/a.mp3", "https://[::1]:8379/", "--exec=id", "-i /etc/passwd", "concat:/etc/passwd", "../../etc/passwd", "\u202e\u0000", "https://", "'; rm -rf / #"])
    assert.match(await w.play(what), /^\([A-Z].*\.\)$/, what);
  assert.equal(w.voice.sessions.length, 0);
  assert.doesNotMatch(w.lines.join(""), /ERROR/);
});

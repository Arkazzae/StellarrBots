// How yt-dlp is asked. A program of the same name that writes down its arguments stands in for it, and where the real
// one is installed, it fetches a tone from a server in this test. Neither goes to a site.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, readdir, readFile, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { temporary, tone } from "./helpers/tones.js";
import { web } from "./helpers/web.js";

const installed = spawnSync("yt-dlp", ["--version"]).status === 0;
const usual = /** @type {string} */ (process.env.PATH);
const signal = new AbortController().signal;

// The bot's programs get the PATH that was there when it was loaded. That one leads to the stand-in and to nothing else,
// so that no mistake in a test can reach a real yt-dlp and through it a site.
const folder = await temporary({ after: () => {} });
const bin = join(folder, "bin");
await mkdir(bin);
const prlimit = spawnSync("sh", ["-c", "command -v prlimit"], { encoding: "utf8" }).stdout.trim();
if (prlimit) await symlink(prlimit, join(bin, "prlimit"));
process.env.PATH = bin;
process.env.STELLARR_BOT_TOKEN = "s3cr3t-credential";
const { canLimit, countRunning } = await import("../src/programs.js");
const { siteOf, sites, YtDlp } = await import("../src/sources/ytdlp.js");
canLimit();
process.env.PATH = usual;
const { until } = await import("./helpers/world.js");

const program = join(bin, "yt-dlp");
const calls = async () => (await readFile(join(folder, "calls"), "utf8")).trim().split("\n").map(line => JSON.parse(line));

/** Puts the stand-in into place. `code` is what it does. */
async function pretend(code) {
  await writeFile(join(folder, "calls"), "");
  await writeFile(program, `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2026.12.01"); process.exit(); }
appendFileSync(${JSON.stringify(join(folder, "calls"))}, JSON.stringify({ args, env: process.env }) + "\\n");
${code}`);
  await chmod(program, 0o755);
}

function source(t, options = {}) {
  const [lines, troubles] = [[], new Map()];
  const write = (line, error) => lines.push(`${line} ${error ?? ""}`);
  const health = { trouble: (about, what) => troubles.set(about, what), fine: about => troubles.delete(about) };
  t.after(() => assert.equal(countRunning(), 0));
  return { lines, troubles, ytdlp: new YtDlp({ sites: Object.keys(sites), cookiesFile: null, playlist: 2, dataDir: null, log: { info: write, warn: write, error: write }, health, ...options }) };
}

const entry = (more = {}) => JSON.stringify({ title: "One", uploader: "Example - Topic", duration: 61.4, webpage_url: "https://www.youtube.com/watch?v=one", ...more });
const answers = (...entries) => `process.stdout.write(${JSON.stringify(entries.join("\n") + "\n")});`;

test("a link belongs to a site by its host alone", () => {
  for (const [link, site] of [["https://www.youtube.com/watch?v=x", "youtube"], ["https://youtu.be/x", "youtube"], ["https://soundcloud.com/a/b", "soundcloud"], ["https://a.bandcamp.com/track/b", "bandcamp"],
    ["https://youtube.com.example.com/", null], ["https://example.com/youtube.com", null], ["https://notyoutube.com/", null], ["https://a.b.bandcamp.com/", null]]) assert.equal(siteOf(new URL(link)), site, link);
});

test("the player routes links through the configured sites", async t => {
  const { Sources } = await import("../src/sources/index.js");
  const { ytdlp } = source(t, { sites: ["youtube"] });
  const sources = new Sources({ ytdlp });
  await pretend(answers(entry()));
  const { tracks } = await sources.resolve("https://youtu.be/one", { signal });
  assert.equal(tracks[0].source, "ytdlp");
  await assert.rejects(sources.resolve("https://soundcloud.com/a/b", { signal }), /switched off/);
  assert.equal((await calls()).length, 1);
});

test("yt-dlp gets a link after --, only the sites that are switched on, and none of the bot's secrets", async t => {
  await pretend(answers(entry()));
  const { ytdlp } = source(t, { sites: ["youtube", "bandcamp"] });
  await ytdlp.start();
  const { tracks, note } = await ytdlp.resolve(new URL("https://youtu.be/one"), { signal });
  assert.deepEqual(tracks, [{ source: "ytdlp", ref: "https://www.youtube.com/watch?v=one", title: "One", artist: "Example", seconds: 61.4, live: false }]);
  assert.equal(note, undefined);
  await ytdlp.search("--exec=id", { signal });
  const [link, words] = await calls();
  assert.deepEqual(link.args.slice(-2), ["--", "https://youtu.be/one"]);
  assert.deepEqual(words.args.slice(-2), ["--", "ytsearch5:--exec=id"]);
  assert.equal(link.args[link.args.indexOf("--use-extractors") + 1], "youtube(:.*)?,bandcamp(:.*)?");
  for (const option of ["--ignore-config", "--no-plugin-dirs", "--no-playlist"]) assert.ok(link.args.includes(option), option);
  assert.deepEqual(Object.keys(link.env).sort(), ["HOME", "LANG", "PATH"]);
});

test("a playlist is cut, and an entry that leads to another site is left out", async t => {
  const { ytdlp } = source(t);
  await pretend(answers(entry(), entry({ webpage_url: "https://evil.example/x" }), entry({ title: "Two", duration: null }), entry({ title: "Three" })));
  const { tracks, note } = await ytdlp.resolve(new URL("https://www.youtube.com/playlist?list=x"), { signal });
  assert.deepEqual(tracks.map(({ title, seconds }) => [title, seconds]), [["One", 61.4], ["Two", null]]);
  assert.match(note, /^I took the first 2/);
  await pretend(answers(entry({ webpage_url: "file:///etc/passwd" })));
  await assert.rejects(ytdlp.resolve(new URL("https://youtu.be/x"), { signal }), { name: "Refusal", message: /nothing to play/ });
  await assert.rejects(ytdlp.open({ ref: "https://evil.example/x" }, { signal }), { name: "Refusal", message: /switched off/ });
});

test("a site that keeps failing is trouble of the operator's, and one private video is not", async t => {
  const { ytdlp, troubles, lines } = source(t);
  await pretend('console.error("ERROR: [youtube] one: Private video. Sign in if you have access"); process.exit(1);');
  for (let i = 0; i < 6; i++) await assert.rejects(ytdlp.resolve(new URL("https://youtu.be/one"), { signal }), { name: "Refusal", message: "The site does not let me play this one." });
  assert.equal(troubles.size, 0);
  await pretend('console.error("ERROR: Unable to download webpage: the message has changed"); process.exit(1);');
  for (let i = 0; i < 5; i++) await assert.rejects(ytdlp.resolve(new URL("https://youtu.be/one"), { signal }), { name: "Refusal", message: "I could not get this from the site." });
  assert.match(troubles.get("ytdlp"), /failed 5 times in a row.*update yt-dlp/);
  assert.match(lines.at(-1), /the message has changed/);
  await pretend(answers(entry()));
  await ytdlp.resolve(new URL("https://youtu.be/one"), { signal });
  assert.equal(troubles.size, 0);
});

test("it ends when nobody waits for it, and when it takes too much", async t => {
  const { ytdlp } = source(t);
  await pretend("setInterval(() => {}, 1000);");
  const stop = new AbortController();
  const asked = ytdlp.resolve(new URL("https://youtu.be/one"), { signal: stop.signal });
  setTimeout(() => stop.abort(), 200);
  await assert.rejects(asked);
  assert.equal(countRunning(), 0);
  await pretend('const part = "x".repeat(1 << 20); const more = () => process.stdout.write(part, more); more();');
  await assert.rejects(ytdlp.resolve(new URL("https://youtu.be/one"), { signal }), { name: "Refusal" });
});

test("the cookies are a copy, so that the operator's file stays as it is", async t => {
  const dataDir = await temporary(t);
  const cookiesFile = join(folder, "cookies.txt");
  await writeFile(cookiesFile, "first");
  const start = async () => {
    const { ytdlp } = source(t, { cookiesFile, dataDir });
    await ytdlp.start();
    return ytdlp;
  };
  await pretend(answers(entry()));
  await (await start()).resolve(new URL("https://youtu.be/one"), { signal });
  const [{ args }] = await calls();
  const copy = args[args.indexOf("--cookies") + 1];
  assert.equal(copy, join(dataDir, "yt-dlp-cookies.txt"));
  // yt-dlp has written new ones, and a restart does not take them away. A newer file of the operator's does.
  await writeFile(copy, "renewed");
  await start();
  assert.equal(await readFile(copy, "utf8"), "renewed");
  await writeFile(cookiesFile, "second");
  await utimes(cookiesFile, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
  await start();
  assert.equal(await readFile(copy, "utf8"), "second");
});

test("the real yt-dlp hands over the sound as it is", { skip: !installed && "yt-dlp is not installed" }, async t => {
  await writeFile(program, `#!/bin/sh\nPATH=${usual} exec yt-dlp "$@"\n`);
  const music = await temporary(t);
  const path = tone(music, "tone.mp3", { seconds: 3 });
  const server = await web(t, { "/tone.mp3": path });
  const { ytdlp } = source(t, { sites: ["local"], known: { local: { hosts: /^127\.0\.0\.1$/, extractors: "generic" } } });
  await ytdlp.start();
  const { tracks: [track] } = await ytdlp.resolve(new URL(`${server.url}/tone.mp3`), { signal });
  assert.deepEqual([track.title, track.ref], ["tone", `${server.url}/tone.mp3`]);
  assert.deepEqual(Buffer.concat(await (await ytdlp.open(track, { signal })).toArray()), await readFile(path));

  // A stream in parts goes through a folder that is gone afterwards.
  const parts = await temporary(t);
  tone(parts, "stream.m3u8", { seconds: 6, more: ["-c:a", "aac", "-f", "hls", "-hls_time", "1", "-hls_list_size", "0"] });
  for (const name of await readdir(parts)) server.pages[`/${name}`] = name.endsWith("m3u8") ? { type: "application/vnd.apple.mpegurl", text: await readFile(join(parts, name), "utf8") } : join(parts, name);
  const folders = async () => (await readdir(tmpdir())).filter(name => name.startsWith("yt-dlp-"));
  const two = await Promise.all([1, 2].map(() => ytdlp.open({ ref: `${server.url}/stream.m3u8` }, { signal })));
  assert.equal((await folders()).length, 2);
  const [first, second] = await Promise.all(two.map(async stream => Buffer.concat(await stream.toArray())));
  assert.deepEqual(first, second);
  assert.ok(first.length > 50_000, String(first.length));
  await until(async () => (await folders()).length === 0, "the folders to go");
  const none = source(t);
  await none.ytdlp.start();
  await assert.rejects(none.ytdlp.resolve(new URL(`${server.url}/tone.mp3`), { signal }), { name: "Refusal" });
});

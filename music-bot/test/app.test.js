// The program as a container runs it: how it starts, what it says when something is missing, and how it ends.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readOgg } from "./helpers/ogg.js";
import { temporary, tone } from "./helpers/tones.js";
import { web } from "./helpers/web.js";
import { until, World } from "./helpers/world.js";

const main = fileURLToPath(new URL("../src/main.js", import.meta.url));
const healthcheck = fileURLToPath(new URL("../src/healthcheck.js", import.meta.url));

const freePort = () => new Promise(resolve => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(String(port)));
  });
});

function run(t, script, env, ...args) {
  const child = spawn(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ...env } });
  t.after(() => { child.kill("SIGKILL"); });
  const result = { child, output: "" };
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { result.output += chunk; });
  result.code = new Promise(resolve => child.on("close", resolve));
  return result;
}

test("a wrong configuration ends the process with every fault in words", async t => {
  const folder = await temporary(t);
  const empty = run(t, main, {});
  assert.equal(await empty.code, 2);
  assert.match(empty.output, /^The configuration has to be corrected:\n- STELLARR_BOT_TOKEN: .*\n- STELLARR_URL: /);
  assert.doesNotMatch(empty.output, /at .*\.js/);
  const unknown = run(t, main, {}, "--nonsense");
  assert.equal(await unknown.code, 2);
  assert.match(unknown.output, /--help/);

  const settings = { STELLARR_URL: "https://chat.example.com", STELLARR_BOT_TOKEN: "s3cr3t", HEALTH_PORT: await freePort() };
  await writeFile(join(folder, "file"), "{}");
  for (const [env, words] of [
    [{ DATA_DIR: join(folder, "file") }, /- DATA_DIR: the folder .* cannot be used/],
    [{ DATA_DIR: join(folder, "data"), PATH: "/nowhere" }, /- ffmpeg: it has to be installed/]
  ]) {
    const wrong = run(t, main, { ...settings, ...env });
    assert.equal(await wrong.code, 2, wrong.output);
    assert.match(wrong.output, words);
    assert.doesNotMatch(wrong.output, /s3cr3t/);
  }
  await writeFile(join(folder, "config.json"), '{"ytdlp":{"enabled":true}}');
  // A PATH with ffmpeg and without yt-dlp.
  const bin = join(folder, "bin");
  await mkdir(bin);
  for (const name of ["ffmpeg", "ffprobe"]) await writeFile(join(bin, name), `#!/bin/sh\nPATH=${process.env.PATH} exec ${name} "$@"\n`, { mode: 0o755 });
  const without = run(t, main, { ...settings, DATA_DIR: join(folder, "data"), CONFIG_FILE: join(folder, "config.json"), PATH: bin });
  assert.equal(await without.code, 2, without.output);
  assert.match(without.output, /- ytdlp: yt-dlp: /);
});

test("--render writes what the bot would play, without Stellarr", async t => {
  const folder = await temporary(t);
  tone(folder, "tone.mp3", { seconds: 3, tags: { title: "Tone", artist: "Example" } });
  const site = await web(t, { "/tone.mp3": join(folder, "tone.mp3") });
  await writeFile(join(folder, "config.json"), JSON.stringify({ library: { folder }, links: { trustedHosts: [site.host] } }));
  const env = { CONFIG_FILE: join(folder, "config.json") };
  for (const what of [`${site.url}/tone.mp3`, "example tone"]) {
    const out = join(folder, "out.ogg");
    const { code, output } = await (async result => ({ code: await result.code, output: result.output }))(run(t, main, env, "--render", what, out));
    assert.equal(code, 0, output);
    assert.ok(output.includes(`Example - Tone (0:03)\n${out}: 0:03\n`), output);
    const { packets, seconds } = readOgg(await readFile(out));
    assert.ok(Math.abs(seconds - 3) < 0.1 && packets.length >= 150);
  }
  const none = run(t, main, env, "--render", "https://127.0.0.1:1/a.mp3", join(folder, "none.ogg"));
  assert.equal(await none.code, 1);
  assert.match(none.output, /private network/);
  assert.equal(await run(t, main, env, "--render", "one").code, 2);
});

test("without a server that takes it the process is healthy, and SIGTERM ends it", async t => {
  const folder = await temporary(t);
  const env = { STELLARR_URL: `http://127.0.0.1:${await freePort()}`, STELLARR_ALLOW_PLAINTEXT: "true", STELLARR_BOT_TOKEN: "s3cr3t", DATA_DIR: join(folder, "data"), HEALTH_PORT: await freePort() };
  const bot = run(t, main, env);
  await until(() => run(t, healthcheck, env).code.then(code => code === 0), "the health check");
  const another = run(t, main, { ...env, DATA_DIR: join(folder, "other") });
  assert.equal(await another.code, 2);
  assert.match(another.output, /HEALTH_PORT: cannot listen/);
  bot.child.kill("SIGTERM");
  assert.equal(await bot.code, 0);
  assert.notEqual(await run(t, healthcheck, env).code, 0);
  assert.doesNotMatch(bot.output, /s3cr3t/);
});

test("the end of the bot takes every program with it", async t => {
  const folder = await temporary(t);
  tone(folder, "One.wav", { seconds: 60 });
  const w = await World.create(t, { config: { library: { folder } } });
  await w.start();
  await until(() => /tracks,/.test(w.lines.join("")), "the library");
  await w.play("one");
  await w.play("one");
  await w.heard(1);
  const programs = async () => {
    const found = [];
    for (const pid of (await readdir("/proc")).filter(name => /^\d+$/.test(name)))
      if ((await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).includes(folder)) found.push(pid);
    return found.length;
  };
  if (process.platform === "linux") assert.ok(await programs() > 0);
  await w.stop();
  if (process.platform === "linux") assert.equal(await programs(), 0);
});

test("a state that cannot be read is put aside, and one that is old is forgotten", async t => {
  const w = await World.create(t);
  const state = join(w.folder, "data", "state.json");
  await mkdir(join(w.folder, "data"));
  const saved = at => ({ at, volume: 100, loop: "off", tracks: [{ source: "library", ref: "a.mp3", title: "A", artist: null, seconds: 1, by: { id: "ada", name: null } }] });
  await writeFile(state, JSON.stringify({ version: 1, servers: { [w.instance.installationId]: saved(Date.now()), old: saved(Date.now() - 31 * 86_400_000) } }));
  await w.start();
  assert.match(await w.command("queue"), /^From before: 1 track, first \*\*A\*\*/);
  assert.equal(await w.command("resume"), "Going on with **A** (0:01).");
  await until(() => w.posted.length === 1, "the message");
  assert.match(w.posted[0], /^I skipped \*\*A\*\* \(0:01\)\. The source of this track is switched off now\.$/);
  await w.stop();
  assert.deepEqual(JSON.parse(await readFile(state, "utf8")).servers, {});
  await rename(state, `${state}.whole`);
  await writeFile(state, '{"version":1,"ser');
  await w.start();
  assert.match(w.lines.join(""), /state\.json\.damaged/);
  assert.equal(await w.command("queue"), "The queue is empty.");
});

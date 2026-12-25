// The whole program: the parts wired together, and the process as the container runs it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer as createWebServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startTestInstance } from "@stellarr/sdk/bots/testing";
import { startApp } from "../src/app.js";
import { parseConfig } from "../src/config.js";
import { createLog } from "../src/log.js";
import { redactor, Secret } from "../src/secret.js";
import { FakeGitHub } from "./helpers/fake-github.js";
import { FakeStellarr } from "./helpers/fake-stellarr.js";
import { githubToken, repo } from "./helpers/world.js";

const other = "example/other";
const manifest = JSON.parse(await readFile(new URL("../stellarr.bot.json", import.meta.url), "utf8"));

async function until(check, what) {
  for (let i = 0; i < 400; i++) {
    const found = await check();
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail(`waited in vain for ${what}`);
}

const freePort = () => new Promise(resolve => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

/** GitHub, a Stellarr webhook and a Stellarr instance with the bot installed. */
async function servers(t, { channels = 1 } = {}) {
  const github = await FakeGitHub.start(Date.now);
  const stellarr = await FakeStellarr.start();
  const instance = await startTestInstance({ manifest, channels });
  const folder = await mkdtemp(join(tmpdir(), "github-bot-"));
  const world = { github, stellarr, instance, folder, running: null, posted: () => instance.messages.map(({ text }) => text).join("\n") };
  t.after(async () => {
    // The bot first: it writes to the folder until it stops, and a folder that fills up again cannot be removed.
    await world.running?.stop();
    await github.stop();
    await stellarr.stop();
    await instance.close();
    await rm(folder, { recursive: true, force: true });
  });
  for (const name of [repo, other]) github.repository(name);
  return world;
}

async function app(t, { webhook = false, bot = true, token = githubToken, config = {}, channels, address, wrongCredential = false } = {}) {
  const world = await servers(t, { channels });
  const { github, stellarr, instance, folder } = world;
  const secrets = {
    github: token === null ? null : new Secret(token), webhook: webhook ? new Secret(stellarr.webhook) : null,
    bot: bot ? new Secret(wrongCredential ? "a-wrong-credential" : instance.connection.token) : null
  };
  const lines = [];
  const log = createLog({ redact: redactor(Object.values(secrets)), write: line => { lines.push(line); } });
  const running = await startApp({
    config: parseConfig({
      repositories: [{ name: repo, branches: ["dev"] }, { name: other }], batchSeconds: 0, botChannel: instance.channelIds[0] ?? "a-channel", ...config
    }, { token: token !== null }),
    secrets, instance: address ?? instance.connection.instance, allowPlaintext: true, dataDir: folder, githubApi: github.url, healthPort: 0
  }, { log });
  world.running = running;
  return { ...world, lines, running };
}

/** Without a way to post, the bot only answers commands. */
const commandsOnly = { config: { delivery: "webhook" } };

test("one connection answers /github and posts the reports", async t => {
  const { github, instance, lines, posted, running } = await app(t);
  await until(() => posted().includes(other), "the first reports");
  assert.match(lines.join(""), /INFO {2}Connected to Stellarr\n/);
  assert.match(posted(), /\*\*example\/repo\*\*\nWatching from now on\. Branches: main, dev\./);
  github.item(repo, { pull: true, title: "Add dark mode" });
  assert.match((await instance.invoke("github", { what: "prs", repo: "repo" })).text, /^\*\*example\/repo\*\*\n#1 “Add dark mode”/);
  assert.deepEqual(running.health.troubles, []);
});

test("reports wait for a server's owner to choose a channel, and go there at once", async t => {
  const { instance, posted, running } = await app(t, { channels: 0 });
  await until(() => running.health.troubles.length > 0, "the trouble");
  assert.match(running.health.troubles.join(), /no server's owner has chosen a channel/);
  instance.allow(["a-channel"]);
  await until(() => posted().includes("Watching from now on"), "the first report");
  await until(() => running.health.troubles.length === 0, "the end of the trouble");
});

test("no report goes to a channel that the owner of another server offers", async t => {
  const { instance, running } = await app(t, { channels: 0 });
  instance.allow(["of-another-server"]);
  await until(() => running.health.troubles.join().includes("of-another-server"), "the trouble");
  assert.equal(instance.messages.length, 0);
  instance.allow(["of-another-server", "a-channel"]);
  await until(() => instance.messages.length > 1, "the reports");
  assert.ok(instance.messages.every(({ channelId }) => channelId === "a-channel"));
});

test("a stop lets a message on its way arrive", async t => {
  const { instance, running } = await app(t, { channels: 0 });
  const attempts = () => running.store.state.outbox.message?.attempts ?? 0;
  await until(() => running.health.troubles.length > 0, "the trouble");
  const before = attempts();
  // The instance takes the message only half a second later, and the stop comes in between.
  instance.refuse("rate_limited", 500);
  instance.allow(["a-channel"]);
  await until(() => attempts() > before, "the next attempt");
  assert.equal(instance.messages.length, 0);
  await running.stop();
  assert.equal(instance.messages.length, 1);
  assert.equal(running.store.state.outbox.message, null);
});

test("a bot that was disabled on the instance is unhealthy", async t => {
  // The instance of the SDK cannot say this, so here is one that says nothing else: it closes each connection with 4403.
  const server = createWebServer().on("upgrade", ({ headers }, socket) => {
    const accept = createHash("sha1").update(`${headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    const protocol = headers["sec-websocket-protocol"]?.split(",")[0];
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${protocol}\r\n\r\n`);
    socket.write(Buffer.from([0x88, 2, 4403 >> 8, 4403 & 255]));
    socket.on("data", () => socket.end());
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  t.after(() => server.close());
  const { running, lines } = await app(t, { address: `http://127.0.0.1:${server.address().port}` });
  await until(() => running.health.troubles.some(trouble => /the bot is disabled/.test(trouble)), "the trouble");
  assert.match(lines.join(""), /4403/);
});

test("/github answers with the state of the repositories", async t => {
  const { github, instance, running } = await app(t, commandsOnly);
  github.run(repo, { conclusion: "failure", number: 3 });
  github.run(repo, { conclusion: "success", workflow: 2, workflowName: "Docs" });
  github.run(repo, { branch: "dev", conclusion: "success", number: 1 });
  github.run(repo, { branch: "dev", status: "in_progress", number: 2 });
  github.item(repo, { pull: true, title: "Add [dark](https://evil.example) mode", draft: true });
  github.alert(repo, "code-scanning");
  const run = github.repositories.get(repo).runs[0].id;

  assert.equal((await instance.invoke("github")).text, [
    "**example/repo**",
    `main: **CI is failing**, “Tests” #3, just now https://github.com/example/repo/actions/runs/${run}`,
    "dev: CI passes, the last run just now, 1 running",
    "Open PRs: 1",
    "Open alerts: code scanning 1, Dependabot 0, secret scanning 0",
    "**example/other**",
    "main: no CI runs",
    "Open PRs: 0",
    "Open alerts: code scanning 0, Dependabot 0, secret scanning 0"
  ].join("\n"));

  const asked = github.requests.length;
  assert.equal((await instance.invoke("github", { what: "PRs", repo: "repo" })).text,
    "**example/repo**\n#1 “Add \\[dark\\](https\\://evil.example) mode” (ada, draft, just now) https://github.com/example/repo/pull/1");
  assert.equal((await instance.invoke("github", { what: "ci example/repo" })).text, [
    "**example/repo**",
    `main: **failed** “Tests” #3, just now https://github.com/example/repo/actions/runs/${run}`,
    "main: passed “Docs” #1",
    "dev: running “Tests” #2",
    "dev: passed “Tests” #1"
  ].join("\n"));
  assert.equal(github.requests.length, asked, "what was read a moment ago is not asked for again");

  assert.deepEqual(await instance.invoke("github", { what: "weather" }), { declined: true, reason: "I do not know “weather”. Try status, prs or ci." });
  assert.deepEqual(await instance.invoke("github", { what: "ci", repo: "example/unknown" }),
    { declined: true, reason: "I do not watch “example/unknown”. I know: example/repo, example/other" });
  assert.equal(instance.messages.length, 0);
  assert.deepEqual(running.health.troubles, []);
});

test("/github tells another channel only what anyone can see on GitHub", async t => {
  const { github, instance, lines } = await app(t, commandsOnly);
  github.repositories.get(repo).info.private = true;
  assert.match((await instance.invoke("github")).text, /example\/repo[^]*example\/other[^]*Open alerts/);
  instance.allow(["of-another-server"]);
  assert.equal((await instance.invoke("github")).text, "**example/other**\nmain: no CI runs\nOpen PRs: 0");
  assert.match(lines.join(""), /commandChannels is not set/);
});

test("/github says so when GitHub does not answer", async t => {
  const { github, instance, lines } = await app(t, commandsOnly);
  github.fail(/other/, { status: 503 });
  assert.equal((await instance.invoke("github", { what: "prs" })).text,
    "**example/repo**\nNo open PRs\n**example/other**\nI cannot tell: GitHub does not answer right now");
  assert.deepEqual(await instance.invoke("github", { what: "prs", repo: "other" }),
    { declined: true, reason: "I cannot tell: GitHub does not answer right now." });
  assert.match(lines.join(""), /HTTP 503/);
});

test("without a token the answer says what it cannot see", async t => {
  const { github, instance } = await app(t, { ...commandsOnly, token: null });
  assert.match((await instance.invoke("github", { what: "status", repo: "repo" })).text, /Alerts: I cannot see them without a GitHub token/);
  assert.ok(github.requests.every(({ headers }) => !headers.authorization));
});

test("reports through a webhook need no bot credential, and go on when Stellarr refuses one", async t => {
  const alone = await app(t, { config: { delivery: "webhook" }, webhook: true, bot: false });
  await until(() => alone.stellarr.messages.join().includes("Watching from now on"), "the first report");
  assert.match(alone.lines.join(""), /commands are off/);

  const refused = await app(t, { config: { delivery: "webhook" }, webhook: true, wrongCredential: true });
  await until(() => refused.running.health.troubles.length > 0, "the trouble");
  assert.match(refused.running.health.troubles.join(), /Stellarr refuses the bot's credential/);
  assert.match(refused.lines.join(""), /4401/);
  await until(() => refused.stellarr.messages.join().includes(other), "reports all the same");
});

// --- the process ------------------------------------------------------------------------------

const main = fileURLToPath(new URL("../src/main.js", import.meta.url));
const healthcheck = fileURLToPath(new URL("../src/healthcheck.js", import.meta.url));

function run(t, script, env, ...args) {
  const child = spawn(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ...env } });
  t.after(() => { child.kill("SIGKILL"); });
  const result = { child, output: "" };
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", chunk => { result.output += chunk; });
  result.code = new Promise(resolve => child.on("close", resolve));
  return result;
}

test("the process reports, survives a restart, stops cleanly and never writes a secret", async t => {
  const { github, instance, folder, posted } = await servers(t);
  await writeFile(join(folder, "config.json"), JSON.stringify({ repositories: [{ name: repo }], batchSeconds: 0, botChannel: instance.channelIds[0] }));
  await writeFile(join(folder, "token"), githubToken);
  const env = {
    CONFIG_FILE: join(folder, "config.json"), DATA_DIR: join(folder, "data"), GITHUB_API_URL: github.url, HEALTH_PORT: String(await freePort()),
    GITHUB_TOKEN_FILE: join(folder, "token"), STELLARR_URL: instance.connection.instance, STELLARR_BOT_TOKEN: instance.connection.token,
    STELLARR_ALLOW_PLAINTEXT: "true"
  };

  const first = run(t, main, env);
  await until(() => instance.messages.length === 1, "the first report");
  assert.equal(await run(t, healthcheck, env).code, 0);
  assert.match((await instance.invoke("github", { what: "prs" })).text, /No open PRs/);
  first.child.kill("SIGTERM");
  assert.equal(await first.code, 0);

  // Everything goes wrong at once: GitHub echoes the token and the owner of the server has taken the channel away.
  const channels = instance.channelIds;
  instance.allow([]);
  github.item(repo, { title: `my token is ${githubToken}` });
  github.fail(/releases/, { status: 500, body: githubToken });
  github.fail(/alerts/, { status: 403, body: githubToken });
  const second = run(t, main, env);
  await until(() => /A message waits: no server's owner has chosen a channel/.test(second.output) && /releases/.test(second.output), "all the trouble");
  const check = run(t, healthcheck, env);
  assert.equal(await check.code, 1);
  assert.match(check.output, /no server's owner has chosen a channel/);
  second.child.kill("SIGINT");
  assert.equal(await second.code, 0);
  assert.equal(instance.messages.length, 1);

  // The message that could not be posted is there after another restart, without the token from the title.
  instance.allow(channels);
  const third = run(t, main, env);
  await until(() => instance.messages.length > 1, "the message that waited");
  assert.match(posted(), /New issue #1 by ada: “my token is \\\[hidden\\\]”/);
  third.child.kill("SIGKILL");
  await third.code;

  const state = await readFile(join(folder, "data", "state.json"), "utf8");
  for (const place of [first.output, second.output, third.output, check.output, state, posted()])
    for (const secret of [githubToken, instance.connection.token]) assert.ok(!place.includes(secret), `${secret.slice(0, 12)}… in\n${place}`);
});

test("a trial run needs no Stellarr, prints the messages, stores nothing and keeps to its number of requests", async t => {
  const { github, folder } = await servers(t);
  await writeFile(join(folder, "config.json"), JSON.stringify({ repositories: [{ name: repo }] }));
  github.item(repo, { title: "seen in the trial" });
  github.run(repo, { conclusion: "failure" });
  const env = { CONFIG_FILE: join(folder, "config.json"), DATA_DIR: join(folder, "data"), GITHUB_API_URL: github.url };
  const trial = run(t, main, env, "--dry-run", "--since", "1h");
  assert.equal(await trial.code, 0, trial.output);
  assert.match(trial.output, /“seen in the trial”/);
  assert.match(trial.output, /CI failed/);
  assert.match(trial.output, /Requests to GitHub: 6\./);
  await assert.rejects(readFile(join(folder, "data", "state.json")));

  github.requests.length = 0;
  const short = run(t, main, env, "--dry-run", "--max-requests", "3");
  assert.equal(await short.code, 0, short.output);
  assert.equal(github.requests.length, 3);
  assert.match(short.output, /Not everything could be looked at/);
});

test("a wrong configuration ends the process with every fault in words", async t => {
  const { folder } = await servers(t);
  await writeFile(join(folder, "config.json"), '{"repositories":[{"name":"nonsense"}],"delivery":"webhook"}');
  const wrong = run(t, main, { CONFIG_FILE: join(folder, "config.json"), STELLARR_WEBHOOK_URL: "https://chat.example.com/s3cr3t" });
  assert.equal(await wrong.code, 2);
  assert.match(wrong.output, /^The configuration has to be corrected:\n- STELLARR_WEBHOOK_URL: .*\n- repositories\[0\]\.name: /);
  assert.doesNotMatch(wrong.output, /s3cr3t|at .*\.js/);
  const unknown = run(t, main, {}, "--nonsense");
  assert.equal(await unknown.code, 2);
  // A file where the data folder should be.
  await writeFile(join(folder, "config.json"), JSON.stringify({ repositories: [{ name: repo }] }));
  const unwritable = run(t, main, {
    CONFIG_FILE: join(folder, "config.json"), STELLARR_URL: "https://chat.example.com", STELLARR_BOT_TOKEN: "credential", DATA_DIR: join(folder, "config.json")
  });
  assert.equal(await unwritable.code, 2);
  assert.match(unwritable.output, /- DATA_DIR: the folder .* cannot be used/);
});

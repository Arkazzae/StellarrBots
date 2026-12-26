// The whole program: /ask from the command to the answer, and the process as the container runs it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startTestInstance } from "@stellarr/sdk/bots/testing";
import { FakeProvider, geminiAnswer, geminiText } from "./helpers/fake-provider.js";
import { apiKey, manifestText, until, world } from "./helpers/world.js";

test("/ask answers with the question on top, formatted for Stellarr", async t => {
  const { provider, instance, running } = await world(t, { answer: () => geminiAnswer("## Tea\n- *green*\n- black") });
  assert.deepEqual(await instance.invoke("ask", { question: "Which *tea*?" }), { text: "**Which \\*tea\\*?**\n**Tea**\n• *green*\n• black" });
  assert.equal(provider.requests.length, 1);
  assert.deepEqual(running.health.troubles, []);
});

test("the bot remembers what was asked before, until /ask-reset, and over a restart", async t => {
  const made = await world(t, { answer: ({ body }) => geminiAnswer(`answer ${body.input.filter(({ type }) => type === "user_input").length}`) });
  const { provider, instance } = made;
  assert.match((await instance.invoke("ask", { question: "first" })).text, /answer 1$/);
  assert.match((await instance.invoke("ask", { question: "second" })).text, /answer 2$/);
  assert.match(geminiText(provider.requests[1]), /Member 1: first\nanswer 1\n\[\d\d:\d\d\] Member 2: second\n/);

  await made.running.stop();
  made.running = await made.start();
  assert.match((await instance.invoke("ask", { question: "third" })).text, /answer 3$/);
  assert.equal((await instance.invoke("ask-reset")).text, "Forgotten. I start afresh in this channel.");
  assert.doesNotMatch(await made.state(), /first|answer/);
  assert.match((await instance.invoke("ask", { question: "fourth" })).text, /answer 1$/);
});

test("a long answer goes on in messages of the bot's own", async t => {
  const long = Array.from({ length: 60 }, (_, at) => `Line ${at} ${"word ".repeat(15)}`.trim()).join("\n");
  const { instance } = await world(t, { answer: () => geminiAnswer(long) });
  const { text } = await instance.invoke("ask", { question: "Tell me everything" });
  await until(() => instance.messages.length === 2, "the other parts");
  const parts = [text, ...instance.messages.map(message => message.text)];
  assert.ok(parts.every(part => part.length <= 2000));
  assert.equal(parts.join("\n"), `**Tell me everything**\n${long}`);
});

test("where the bot may not post, a long answer is cut and says so", async t => {
  const { instance } = await world(t, { channels: 0, answer: () => geminiAnswer("word ".repeat(1000)) });
  const { text } = await instance.invoke("ask", { question: "Tell me everything" });
  assert.ok(text.length <= 2000);
  assert.match(text, /word\n\*\(There is more, but I may post only one message in this channel\.\)\*$/);
});

test("an answer that takes longer than a command may follows as a message", async t => {
  const { provider, instance } = await world(t);
  provider.next.push({ afterMs: 13_500, body: geminiAnswer("At last.") });
  assert.deepEqual(await instance.invoke("ask", { question: "Slow?" }), { text: "**Slow?**\nThis takes a little longer. The answer follows here." });
  assert.equal(instance.messages.length, 0);
  await until(() => instance.messages.length === 1, "the answer");
  assert.equal(instance.messages[0].text, "**Slow?**\nAt last.");
});

test("a stop tells who waits, and the bot is unhealthy while the credential is refused", async t => {
  const { provider, instance, running } = await world(t);
  provider.next.push({ afterMs: 5000 });
  const waiting = instance.invoke("ask", { question: "Will this end?" });
  await until(() => provider.requests.length === 1, "the request");
  const start = performance.now();
  await running.stop();
  assert.ok(performance.now() - start < 3000);
  assert.deepEqual(await waiting, { declined: true, reason: "I was stopped before the answer was there. Ask again in a moment." });

  const refused = await world(t, { wrongCredential: true });
  await until(() => refused.running.health.troubles.length > 0, "the trouble");
  assert.match(refused.running.health.troubles.join(), /Stellarr refuses the bot's credential/);
});

test("faults of the provider: words for the member, the reason in the log, and a trouble only when a person has to act", async t => {
  const { provider, instance, running, log } = await world(t);
  provider.next.push({ status: 401, body: { error: { code: "authentication", message: `API key ${apiKey} not valid.` } } });
  assert.deepEqual(await instance.invoke("ask", { question: "one" }), { declined: true, reason: "I am not allowed to use this model. Whoever runs me has to look at it." });
  assert.match(log(), /ERROR gemini \(gemini-helium\): HTTP 401, authentication, API key \*\*\* not valid\./);
  assert.deepEqual(running.health.troubles, ["gemini: the provider refuses the key"]);
  assert.match((await instance.invoke("ask", { question: "two" })).text, /Hello!/);
  assert.deepEqual(running.health.troubles, []);

  provider.next.push({ status: 400, body: { error: { code: "safety", message: "blocked" } } });
  assert.deepEqual(await instance.invoke("ask", { question: "three" }), { declined: true, reason: "The model does not answer this." });
  // Busy twice, then well: the member notices nothing.
  provider.next.push("drop", { status: 503, headers: { "Retry-After": "0" } });
  assert.match((await instance.invoke("ask", { question: "four" })).text, /Hello!/);
  assert.deepEqual(await instance.invoke("ask", { question: "five", model: "other" }), { declined: true, reason: "I do not know this model. I have: gemini" });
  assert.doesNotMatch(log(), /\b(?:one|two|three|four|five)\b/, "no question gets into the log");
});

// --- the process ------------------------------------------------------------------------------

const main = fileURLToPath(new URL("../src/main.js", import.meta.url));
const healthcheck = fileURLToPath(new URL("../src/healthcheck.js", import.meta.url));

const freePort = () => new Promise(resolve => {
  const server = createServer().listen(0, "127.0.0.1", () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});

function run(t, script, env, ...args) {
  const child = spawn(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ...env } });
  t.after(() => { child.kill("SIGKILL"); });
  const result = { child, output: "", errors: "" };
  child.stdout.setEncoding("utf8").on("data", chunk => { result.output += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { result.errors += chunk; });
  result.code = new Promise(resolve => child.on("close", resolve));
  return result;
}

async function folderWith(t, config) {
  const folder = await mkdtemp(join(tmpdir(), "llm-bot-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, "config.json"), typeof config === "string" ? config : JSON.stringify(config));
  return folder;
}

test("the process answers, is healthy, stops cleanly and never writes a secret or a question", async t => {
  const provider = await FakeProvider.start(t, () => geminiAnswer("An answer."));
  const instance = await startTestInstance({ manifest: JSON.parse(manifestText) });
  t.after(() => instance.close());
  const folder = await folderWith(t, { models: [{ name: "gemini", provider: "gemini", model: "gemini-helium", baseUrl: provider.url }] });
  await writeFile(join(folder, "key"), `${apiKey}\n`);
  // A manifest beside the configuration gives the bot a name of its own.
  await writeFile(join(folder, "stellarr.bot.json"), manifestText.replace('"LLM Bot"', '"Robin"'));
  const env = {
    CONFIG_FILE: join(folder, "config.json"), DATA_DIR: join(folder, "data"), HEALTH_PORT: String(await freePort()), GEMINI_API_KEY_FILE: join(folder, "key"),
    STELLARR_URL: instance.connection.instance, STELLARR_BOT_TOKEN: instance.connection.token, STELLARR_ALLOW_PLAINTEXT: "true"
  };
  const bot = run(t, main, env);
  assert.match((await instance.invoke("ask", { question: "a secret question" })).text, /An answer\./);
  assert.equal(provider.requests[0].headers["x-goog-api-key"], apiKey);
  assert.match(provider.requests[0].body.system_instruction, /^You are Robin, a bot in Stellarr/);
  assert.match(bot.output, /INFO {2}Connected to Stellarr\n/);
  assert.equal(await run(t, healthcheck, env).code, 0);
  bot.child.kill("SIGTERM");
  assert.equal(await bot.code, 0);
  for (const secret of [apiKey, instance.connection.token, "a secret question", "An answer"]) assert.ok(!(bot.output + bot.errors).includes(secret), bot.output);
  assert.ok(!(await readFile(join(folder, "data", "state.json"), "utf8")).includes(apiKey));
});

test("--try prints the answer as it would be posted and needs no Stellarr", async t => {
  const provider = await FakeProvider.start(t, () => geminiAnswer("# It is a cat"));
  const folder = await folderWith(t, { models: [{ name: "gemini", provider: "gemini", model: "gemini-helium", baseUrl: provider.url }] });
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  await writeFile(join(folder, "cat.png"), png);
  await writeFile(join(folder, "note.md"), "It purrs.");
  const env = { CONFIG_FILE: join(folder, "config.json"), GEMINI_API_KEY: apiKey };
  const trial = run(t, main, env, "--try", "What is this?", "--image", join(folder, "cat.png"), "--file", join(folder, "note.md"));
  assert.equal(await trial.code, 0, trial.errors);
  assert.equal(trial.output, "**It is a cat**\n");
  const [{ body }] = provider.requests;
  assert.deepEqual(body.input[0].content[1], { type: "image", data: png.toString("base64"), mime_type: "image/png" });
  assert.match(body.input[0].content[2].text, /text file “note\.md”, 9 B, its text follows\)\n {4}It purrs\.\n\(It is/);

  provider.next.push({ status: 404, body: { error: { code: "model_not_found", message: "no such model" } } });
  const wrong = run(t, main, env, "--try", "What is this?");
  assert.equal(await wrong.code, 1);
  assert.match(wrong.output, /^\(declined\) The provider does not know this model/);
  assert.match(wrong.errors, /HTTP 404, model_not_found, no such model/);
});

test("a wrong configuration ends the process with every fault in words", async t => {
  const folder = await folderWith(t, { models: [{ name: "a b", provider: "gemini", model: "gemini-helium" }], timeZone: "Mars" });
  const wrong = run(t, main, { CONFIG_FILE: join(folder, "config.json"), GEMINI_API_KEY: "a key with spaces" });
  assert.equal(await wrong.code, 2);
  assert.match(wrong.errors, /^The configuration has to be corrected:\n- STELLARR_BOT_TOKEN: missing.*\n- STELLARR_URL: missing.*\n- models\[0\]\.name: .*\n- timeZone: /);
  assert.doesNotMatch(wrong.errors, /at .*\.js/);
  const unknown = run(t, main, {}, "--nonsense");
  assert.equal(await unknown.code, 2);
});

test("the SDK keeps private questions, files and channel replies separate", async t => {
  const { manifestOf } = await import("../src/manifest.js");
  const manifest = JSON.stringify(manifestOf({ id: "robin", name: "Robin" }));
  const { instance, provider } = await world(t, { manifest });
  await instance.say({ author: "Ben", text: "channel-only" });
  const reply = await instance.say({ author: "Ada", text: "@robin what was said?" });
  assert.equal(reply.text, "Hello!");
  assert.match(geminiText(provider.requests[0]), /channel-only/);
  const direct = await instance.say({
    direct: true, author: "Ada", text: "private-only",
    attachments: [{ name: "report.txt", type: "text/plain", bytes: Buffer.from("inside-file") }]
  });
  assert.equal(direct.text, "Hello!");
  assert.match(geminiText(provider.requests[1]), /inside-file/);
  assert.doesNotMatch(geminiText(provider.requests[1]), /channel-only/);
  await instance.say({ direct: true, author: "Ben", text: "another question" });
  assert.doesNotMatch(geminiText(provider.requests[2]), /private-only|inside-file|channel-only/);
  await instance.say({ author: "Ada", text: "one more", replyTo: reply.messageId });
  assert.doesNotMatch(geminiText(provider.requests[3]), /private-only|inside-file/);
  assert.equal(instance.messages.length, 0);
});

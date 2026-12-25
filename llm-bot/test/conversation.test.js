// Being called with @name or a reply, and /ask where the bot can read the channel: Stellarr 0.8.1 and later.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Answerer } from "../src/answerer.js";
import { createCall } from "../src/calls.js";
import { createCommands } from "../src/commands.js";
import { parseConfig } from "../src/config.js";
import { Declined } from "../src/declined.js";
import { Health } from "../src/health.js";
import { Jobs } from "../src/jobs.js";
import { Limits } from "../src/limits.js";
import { Line } from "../src/line.js";
import { createLog } from "../src/log.js";
import { Memory } from "../src/memory.js";
import { Outlet } from "../src/outlet.js";
import { Model } from "../src/providers/index.js";
import { Secret } from "../src/secret.js";
import { Store } from "../src/store.js";
import { texts } from "../src/texts.js";
import { FakeChannel, ReadError } from "./helpers/fake-channel.js";
import { FakeProvider, geminiAnswer, geminiText } from "./helpers/fake-provider.js";
import { until } from "./helpers/world.js";

const ada = { name: "Ada", handle: "ada" };
const ben = { name: "Ben", handle: "ben" };
const self = { name: "LLM Bot", handle: "llm-bot", kind: "self" };
const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const webp = Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1");
const minute = 60_000;

/** The bot without a connection: `call` and `ask` are what the SDK would call, `sent` is what it would post. */
async function bot(t, { config = {}, posts = true, channel = new FakeChannel(), answer = () => geminiAnswer("An answer.") } = {}) {
  const provider = await FakeProvider.start(t, answer);
  const settings = parseConfig({ models: [{ name: "gemini", provider: "gemini", model: "gemini-helium", baseUrl: provider.url }], timeZone: "UTC", ...config });
  const lines = [];
  const log = createLog({ redact: text => text, write: line => { lines.push(line); } });
  const store = Store.inMemory();
  const jobs = new Jobs({ log });
  const memory = new Memory(settings, { store });
  const sent = [];
  const connection = {
    features: ["messages.send", "conversations"], destinations: posts ? [{ installationId: channel.installationId, channelId: channel.channelId }] : [],
    send: async message => { sent.push(message); }
  };
  const answerer = new Answerer({
    models: settings.models.map(model => new Model(model, { key: new Secret("k-1"), log })), config: settings, bot: { id: "llm-bot", name: "LLM Bot" },
    limits: new Limits(settings, { store }), line: new Line(settings), health: new Health(), log
  });
  const parts = { answerer, memory, outlet: new Outlet({ bot: () => connection, config: settings, jobs, log }), config: settings, jobs, log };
  return { provider, channel, store, sent, jobs, log: () => lines.join(""), call: createCall(parts), ...createCommands(parts) };
}

test("a mention: the model gets the channel, the pictures and where it is", async t => {
  const { provider, channel, call } = await bot(t);
  const start = Date.now() - 10 * minute;
  channel.say(ben, "The build is broken", { at: start, files: [{ name: "error.png", type: "image/png", bytes: png, width: 40, height: 30 }] });
  channel.say(self, "Which one?", { at: start + 1000 });
  channel.say(self, `**Why?**\n${texts.later}`, { at: start + 1500 });
  const message = channel.say(ada, "@llm-bot what does the picture say?", { at: start + 2000 });
  channel.say(ben, "said later", { at: start + 3000 });
  assert.equal(await call(channel.context({ message })), "An answer.");
  const [{ body }] = provider.requests;
  assert.match(body.system_instruction, /This is the channel “general” of the server “Example”\. People call you by writing @llm-bot/);
  assert.deepEqual(body.input.map(({ type, content }) => [type, ...content.map(part => part.type)]), [["user_input", "text", "image"], ["model_output", "text"], ["user_input", "text"]]);
  assert.equal(body.input[0].content[1].data, png.toString("base64"));
  const seen = geminiText(provider.requests[0]);
  assert.match(seen, /Ben \(@ben\): The build is broken\n {4}\(picture “error\.png”, 40×30, it follows\)\n<image>\nWhich one\?\n\[\d\d:\d\d\] Ada \(@ada\): @llm-bot what does the picture say\?\n/);
  assert.match(seen, /Answer the last message, the one of Ada\.\)$/);
  assert.doesNotMatch(seen, /said later|takes a little longer/);
});

test("a reply to an old message brings that message along", async t => {
  const { provider, channel, call } = await bot(t, { config: { history: { messages: 5 } } });
  const old = channel.say(self, "Use a semaphore.", { at: Date.now() - 50 * minute });
  for (let i = 0; i < 20; i++) channel.say(ben, `chat ${i}`, { at: Date.now() - 20 * minute });
  const message = channel.say(ada, "Why?", { replyTo: old });
  await call(channel.context({ message }));
  const seen = geminiText(provider.requests[0]);
  assert.match(seen, /older messages are left out ---\nUse a semaphore\.\n\[\d\d:\d\d\] Ben \(@ben\): chat 16\n/);
  assert.match(seen, /Ada \(@ada\), in reply to you at \d\d:\d\d \(“Use a semaphore\.”\): Why\?/);
});

test("without the permission to read, a call shows the message and what it replies to", async t => {
  const { provider, channel, call } = await bot(t, { channel: new FakeChannel({ readsHistory: false }) });
  channel.say(ben, "a private matter");
  const target = channel.say(ben, "2 + 2 = 5");
  await call(channel.context({ message: channel.say(ada, "@llm-bot is this right?", { replyTo: target }) }));
  const seen = geminiText(provider.requests[0]);
  assert.match(seen, /Ben \(@ben\): 2 \+ 2 = 5\n.*in reply to Ben/);
  assert.doesNotMatch(seen, /private matter/);
});

test("files: what fits is shown, a large picture as a preview, the rest in words", async t => {
  const { provider, channel, call } = await bot(t);
  const message = channel.say(ada, "@llm-bot look", { files: [
    { name: "huge.png", type: "image/png", bytes: png, size: 30_000_000, preview: webp, width: 9000, height: 9000 },
    { name: "drawing.avif", type: "image/avif", bytes: Buffer.from("\0\0\0\x1cftypavif", "latin1"), preview: webp },
    { name: "clip.mp4", type: "video/mp4", bytes: Buffer.alloc(10), size: 5_000_000 },
    { name: "wrong.jpg", type: "image/jpeg", bytes: png },
    { name: "fake.png", type: "image/png", bytes: Buffer.from("this is no picture") },
    { name: "a.zip", type: "application/zip", bytes: Buffer.alloc(3) },
    { name: "code.py", type: "application/octet-stream", bytes: Buffer.from("print(1)\n") }
  ] });
  await call(channel.context({ message }));
  assert.deepEqual(channel.reads, ["history", "huge.png?preview=1", "drawing.avif", "drawing.avif?preview=1", "wrong.jpg", "fake.png", "fake.png?preview=1", "code.py"]);
  const { content } = provider.requests[0].body.input[0];
  // The type is what the bytes say, not the name.
  assert.deepEqual(content.filter(({ type }) => type === "image").map(({ mime_type }) => mime_type), ["image/webp", "image/webp", "image/png"]);
  const seen = geminiText(provider.requests[0]);
  for (const words of ["video “clip.mp4”, 5.0 MB, not shown to you", "picture “fake.png”, 18 B, not shown to you", "file “a.zip”, 3 B, not shown to you", "text file “code.py”, 9 B, its text follows)\n    print(1)"])
    assert.ok(seen.includes(words), `${words} in\n${seen}`);
});

test("no more files than the configuration allows, and one that cannot be read costs nothing but itself", async t => {
  const { provider, channel, call, log } = await bot(t, { config: { history: { attachments: 2 } } });
  const file = name => ({ name, type: "image/png", bytes: png });
  channel.say(ben, "", { files: [file("old.png")] });
  const message = channel.say(ada, "@llm-bot which?", { files: [file("1.png"), file("broken.png"), file("3.png"), file("4.png")] });
  const context = channel.context({ message });
  const read = context.attachment;
  context.attachment = async (attachment, options) => {
    if (attachment.name === "broken.png") throw new ReadError("failed");
    return read(attachment, options);
  };
  assert.equal(await call(context), "An answer.");
  assert.equal(provider.requests[0].body.input[0].content.filter(({ type }) => type === "image").length, 2);
  assert.match(log(), /An attachment could not be read: failed/);
  assert.doesNotMatch(log(), /broken\.png/);
});

test("/ask reads the channel where it may, and remembers by itself where it may not", async t => {
  const reading = await bot(t);
  reading.channel.say(ada, "Lunch is at one.", { at: Date.now() - minute });
  assert.equal(await reading.ask(reading.channel.context({ actor: "ada", args: { question: "When is lunch?" } })), "**When is lunch?**\nAn answer.");
  assert.match(geminiText(reading.provider.requests[0]), /Lunch is at one\.\n\[\d\d:\d\d\] Ada \(@ada\): When is lunch\?\n/);
  assert.deepEqual(reading.store.state.channels, {}, "what is in the channel is not kept a second time");

  for (const options of [{ readsHistory: false }, { supported: false }]) {
    const { provider, channel, ask } = await bot(t, { channel: new FakeChannel(options) });
    channel.say(ada, "Lunch is at one.");
    await ask(channel.context({ actor: "ada", args: { question: "first" } }));
    await ask(channel.context({ actor: "ada", args: { question: "second" } }));
    assert.match(geminiText(provider.requests[1]), /Member 1: first\nAn answer\.\n\[\d\d:\d\d\] Member 1: second/);
    assert.doesNotMatch(geminiText(provider.requests[1]), /Lunch/);
  }
});

test("after /ask-reset the bot sees only what came later", async t => {
  const { provider, channel, call, ...commands } = await bot(t);
  channel.say(ada, "The password of the day is tulip", { at: Date.now() - minute });
  await commands["ask-reset"](channel.context({ actor: "ada", args: {} }));
  await call(channel.context({ message: channel.say(ada, "@llm-bot what did I say?", { at: Date.now() + 1 }) }));
  assert.doesNotMatch(geminiText(provider.requests[0]), /tulip/);
  assert.match(geminiText(provider.requests[0]), /older messages are left out/);
});

test("an answer to a message may be long, and what is beyond that follows", async t => {
  const long = "word ".repeat(6000).trim();
  const { channel, call, sent, jobs } = await bot(t, { config: { limits: { answerCharacters: 50_000 } }, answer: () => geminiAnswer(long) });
  const first = await call(channel.context({ message: channel.say(ada, "@llm-bot tell me") }));
  assert.ok(first.length > 19_000 && first.length <= 20_000);
  await jobs.stop(new Declined("stop"));
  assert.ok(sent.every(({ text }) => text.length <= 2000));
  assert.equal([first, ...sent.map(({ text }) => text)].join(" "), long);
  assert.equal(new Set(sent.map(({ key }) => key)).size, sent.length);
});

test("an answer above answerCharacters is cut and says so", async t => {
  const { channel, call } = await bot(t, { config: { limits: { answerCharacters: 500 } }, answer: () => geminiAnswer("word ".repeat(1000)) });
  const text = await call(channel.context({ message: channel.say(ada, "@llm-bot tell me") }));
  assert.ok(text.length < 600);
  assert.match(text, /\n\*\(The answer went on\. This is as much as I may write\.\)\*$/);
});

test("a call that ends early ends the request, and says nothing", async t => {
  const { provider, channel, call, log } = await bot(t);
  provider.next.push({ afterMs: 10_000 });
  const ended = new AbortController();
  const waiting = call(channel.context({ message: channel.say(ada, "@llm-bot hm"), signal: ended.signal }));
  await until(() => provider.requests.length === 1, "the request");
  ended.abort(new Error("deleted"));
  assert.equal((await waiting).reason, undefined);
  assert.doesNotMatch(log(), /ERROR/);
});

test("a channel that cannot be read is a decline in words", async t => {
  const { channel, call, log } = await bot(t);
  const context = channel.context({ message: channel.say(ada, "@llm-bot hm"), history: async () => { throw new ReadError("failed"); } });
  assert.equal((await call(context)).reason, "I could not read the channel just now. Try again in a moment.");
  assert.match(log(), /WARN {2}The channel could not be read: failed/);
});

test("a command without a way to answer later is declined in time, and the request ends", async t => {
  const { provider, channel, ask, sent } = await bot(t, { posts: false });
  provider.next.push({ afterMs: 10_000 });
  const start = performance.now();
  const { reason } = await ask(channel.context({ actor: "ada", ttlMs: 3500, args: { question: "Slow?" } }));
  assert.equal(reason, texts.noLater);
  assert.ok(reason.length <= 200);
  assert.ok(performance.now() - start < 2000);
  assert.deepEqual(sent, []);
});

test("what goes wrong after the short line is said in the channel", async t => {
  const { provider, channel, ask, sent, jobs } = await bot(t);
  provider.next.push({ afterMs: 1500, status: 400, body: { error: { code: "safety", message: "" } } });
  assert.equal(await ask(channel.context({ actor: "ada", ttlMs: 3500, args: { question: "Slow?" } })), `**Slow?**\n${texts.later}`);
  await until(() => sent.length === 1, "the message");
  assert.equal(sent[0].text, "**Slow?**\nThe model does not answer this.");
  await jobs.stop(new Declined("stop"));
});

test("a conversation the model cannot hold is tried once more with a quarter of it", async t => {
  const { provider, channel, call, log } = await bot(t, { config: { history: { characters: 4000 } } });
  for (let i = 0; i < 30; i++) channel.say(ben, `chat ${i} ${"x".repeat(100)}`, { at: Date.now() - minute });
  provider.next.push({ status: 400, body: { error: { code: "invalid_request", message: "The input token count exceeds the maximum number of tokens allowed (4096)." } } });
  assert.equal(await call(channel.context({ message: channel.say(ada, "@llm-bot hm") })), "An answer.");
  const [whole, quarter] = provider.requests.map(request => geminiText(request).match(/chat/g).length);
  assert.ok(whole > 3 * quarter && quarter > 0, `${whole} and ${quarter}`);
  assert.match(log(), /Lower history\.characters/);
});

test("the bot says everything in the words of the configuration", async t => {
  const config = { limits: { memberPerMinute: 2 }, texts: { reset: "Vergessen.", memberMinute: "Zu viele Fragen, noch {seconds} s.", unknownModel: "Ich habe: {models}", later: "Moment noch." } };
  const { provider, channel, call, sent, jobs, ...commands } = await bot(t, { config });
  assert.equal(await commands["ask-reset"](channel.context({ actor: "ada", args: {} })), "Vergessen.");
  assert.equal((await commands.ask(channel.context({ actor: "ada", args: { question: "Hm?", model: "other" } }))).reason, "Ich habe: gemini");
  provider.next.push({ afterMs: 1500, body: geminiAnswer("Spät.") });
  assert.equal(await commands.ask(channel.context({ actor: "ada", ttlMs: 3500, args: { question: "Hm?" } })), "**Hm?**\nMoment noch.");
  await until(() => sent.length === 1, "the message");
  // The short line is left out of the conversation in these words too.
  channel.say(self, "**Hm?**\nMoment noch.");
  await call(channel.context({ message: channel.say(ada, "@llm-bot and now?") }));
  assert.doesNotMatch(geminiText(provider.requests.at(-1)), /Moment noch/);
  assert.match((await commands.ask(channel.context({ actor: "ada", args: { question: "Hm?" } }))).reason, /^Zu viele Fragen, noch \d+ s\.$/);
  await jobs.stop(new Declined("stop"));
});

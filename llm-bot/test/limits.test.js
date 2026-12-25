// Who may ask how much, who waits for whom, and what is remembered. The clock is moved by hand.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseConfig } from "../src/config.js";
import { Declined } from "../src/declined.js";
import { Health } from "../src/health.js";
import { Limits } from "../src/limits.js";
import { Line } from "../src/line.js";
import { Memory } from "../src/memory.js";
import { Store } from "../src/store.js";

const minute = 60_000;
const hour = 60 * minute;
const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const configOf = more => parseConfig({ models: [{ name: "a", provider: "gemini", model: "b" }], ...more });
const never = new AbortController().signal;

test("a member, everybody and the day have their limits", async () => {
  let now = Date.parse("2026-12-25T21:30:00Z");
  const store = Store.inMemory();
  const config = configOf({ timeZone: "Europe/Warsaw", limits: { memberPerMinute: 2, perMinute: 3, memberPerDay: 3, perDay: 5, tokensPerDay: 1000 } });
  const limits = new Limits(config, { store, now: () => now });
  await limits.take("ada");
  now += 10_000;
  await limits.take("ada");
  await assert.rejects(limits.take("ada"), new Declined("That was a lot of questions. Try again in 50 s."));
  await limits.take("ben");
  await assert.rejects(limits.take("eve"), new Declined("Many people are asking right now. Try again in 50 s."));
  now += minute;
  await limits.take("ada");
  await assert.rejects(limits.take("ada"), new Declined("You have used up your questions for today. New ones come at midnight."));
  await limits.take("eve");
  await assert.rejects(limits.take("ben"), new Declined("Today's budget for answers is used up. It starts anew at midnight."));
  assert.deepEqual(store.state.usage.members, { ada: 3, ben: 1, eve: 1 });
  // Midnight in Warsaw, not in London.
  now = Date.parse("2026-12-25T23:01:00Z");
  await limits.take("ada");
  await limits.spend(999);
  await limits.take("ben");
  await limits.spend(1);
  await assert.rejects(limits.take("eve"), /budget/);
});

test("questions asked at once are counted one by one", async () => {
  const limits = new Limits(configOf({ limits: { memberPerMinute: 2 } }), { store: Store.inMemory() });
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => limits.take("ada")));
  assert.equal(results.filter(({ status }) => status === "fulfilled").length, 2);
});

test("one question at a time in a channel, in order, and only so many in all", async () => {
  const line = new Line(configOf({ limits: { atOnce: 2, waiting: 2 } }));
  const events = [];
  const ends = {};
  const job = name => () => new Promise(resolve => { events.push(name); ends[name] = resolve; });
  const settle = () => new Promise(resolve => setTimeout(resolve, 5));
  const all = [line.run("x", never, job("x1")), line.run("x", never, job("x2")), line.run("x", never, job("x3")), line.run("y", never, job("y1")), line.run("z", never, job("z1"))];
  await assert.rejects(line.run("x", never, job("x4")), /Several questions are waiting/);
  await settle();
  assert.deepEqual(events, ["x1", "y1"]);
  ends.y1();
  await settle();
  assert.deepEqual(events, ["x1", "y1", "z1"]);
  ends.x1();
  await settle();
  assert.deepEqual(events, ["x1", "y1", "z1", "x2"]);
  ends.x2();
  await settle();
  ends.x3();
  ends.z1();
  await Promise.all(all);
  await line.run("x", never, async () => {});
});

test("who gives up while waiting leaves the line, and the order stays", async () => {
  const line = new Line(configOf({ limits: { atOnce: 1, waiting: 5 } }));
  const events = [];
  let end;
  const first = line.run("x", never, () => new Promise(resolve => { end = resolve; }));
  const impatient = new AbortController();
  const second = line.run("x", impatient.signal, async () => { events.push("second"); });
  const other = line.run("y", impatient.signal, async () => { events.push("other"); });
  const third = line.run("x", never, async () => { events.push("third"); });
  await new Promise(resolve => setTimeout(resolve, 5));
  impatient.abort(new Error("enough"));
  await assert.rejects(second, /enough/);
  await assert.rejects(other, /enough/);
  assert.deepEqual(events, []);
  end();
  await Promise.all([first, third]);
  assert.deepEqual(events, ["third"]);
  // A fault of one question is not a fault of the next.
  await assert.rejects(line.run("x", never, async () => { throw new Error("broken"); }), /broken/);
  assert.equal(await line.run("x", never, async () => 7), 7);
});

test("the memory is bounded in number, length and time", async () => {
  let now = Date.parse("2026-12-25T12:00:00Z");
  const store = Store.inMemory();
  const memory = new Memory(configOf({ memory: { exchanges: 3, hours: 2 } }), { store, now: () => now });
  for (const question of ["1", "2", "3", "4"]) {
    now += minute;
    await memory.remember("x", { actor: question === "2" ? "ben" : "ada", question, answer: "ok" });
  }
  const seen = memory.entries("x", { actor: "eve", question: "5" });
  assert.deepEqual(seen.map(({ kind, name, text }) => (kind === "self" ? text : `${name}: ${text}`)), ["Member 1: 2", "ok", "Member 2: 3", "ok", "Member 2: 4", "ok", "Member 3: 5"]);
  assert.deepEqual(memory.entries("y", { actor: "eve", question: "5" }).length, 1);
  await memory.remember("x", { actor: "ada", question: "long", answer: "x".repeat(39_996) });
  assert.deepEqual(store.state.channels.x.exchanges.map(({ question }) => question), ["long"]);
  now += 2 * hour;
  assert.equal(memory.entries("x", { actor: "eve", question: "5" }).length, 1);
  await memory.sweep();
  assert.deepEqual(store.state.channels, {});
  const off = new Memory(configOf({ memory: { exchanges: 0 } }), { store });
  await off.remember("x", { actor: "ada", question: "q", answer: "a" });
  assert.deepEqual(store.state.channels, {});
});

test("the state survives a restart, and a damaged file does not stop the bot", async t => {
  const folder = await mkdtemp(join(tmpdir(), "llm-bot-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const health = new Health();
  const store = await Store.open(folder, { log: quiet, health });
  await store.update(state => { state.usage.tokens = 5; });
  assert.equal((await Store.open(folder, { log: quiet })).state.usage.tokens, 5);
  await writeFile(join(folder, "state.json"), "{ half");
  assert.equal((await Store.open(folder, { log: quiet })).state.usage.tokens, 0);
  assert.equal(await readFile(join(folder, "state.json.damaged"), "utf8"), "{ half");
  await writeFile(join(folder, "state.json"), '{"version":2}');
  await assert.rejects(Store.open(folder, { log: quiet }), /newer version/);
  await rm(folder, { recursive: true });
  await assert.rejects(store.update(() => {}));
  assert.match(health.troubles.join(), /the state cannot be written/);
});

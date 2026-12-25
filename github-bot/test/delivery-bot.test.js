// Posting over the bot's own connection, against the instance that comes with the SDK.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { connectBot, decline, SendError } from "@stellarr/sdk/bots";
import { startTestInstance } from "@stellarr/sdk/bots/testing";
import { botDelivery } from "../src/delivery/bot.js";
import { minute, repo, World } from "./helpers/world.js";

const manifest = JSON.parse(await readFile(new URL("../stellarr.bot.json", import.meta.url), "utf8"));
const message = { text: "hello", key: "k1" };

async function connected(t, channels) {
  const instance = await startTestInstance({ manifest, channels });
  t.after(() => instance.close());
  const bot = await connectBot({ ...instance.connection, commands: { github: () => decline() }, logger: {} });
  t.after(() => bot.close());
  return { instance, bot };
}

test("a message goes to the named channel and to no other", async t => {
  const { instance, bot } = await connected(t, 1);
  const [first] = instance.channelIds;
  const unnamed = await botDelivery({ bot: () => bot, channel: null }).post(message);
  assert.equal(unnamed.result, "blocked", "the only channel may be one that another server's owner offers");
  assert.match(unnamed.why, new RegExp(`botChannel is not set.*: ${first}$`));
  const delivery = botDelivery({ bot: () => bot, channel: first });
  assert.deepEqual(await delivery.post(message), { result: "delivered" });
  assert.deepEqual(instance.messages.map(({ channelId, text, key }) => ({ channelId, text, key })), [{ channelId: first, ...message }]);
  assert.deepEqual(await delivery.post(message), { result: "delivered" });
  assert.equal(instance.messages.length, 1, "the same key posts once");

  const pair = await connected(t, 2);
  const [one, two] = pair.instance.channelIds;
  assert.equal((await botDelivery({ bot: () => pair.bot, channel: two }).post(message)).result, "delivered");
  assert.equal(pair.instance.messages[0].channelId, two);
  const wrong = await botDelivery({ bot: () => pair.bot, channel: "another" }).post(message);
  assert.equal(wrong.result, "blocked");
  assert.match(wrong.why, new RegExp(`botChannel is not one of those chosen .*: ${one}, ${two}$`));
});

test("a channel that was taken away blocks the message, and one that comes back takes it", async t => {
  const { instance, bot } = await connected(t, 1);
  const channels = instance.channelIds;
  const delivery = botDelivery({ bot: () => bot, channel: channels[0] });
  const heard = count => new Promise(resolve => {
    const look = () => (bot.destinations.length === count ? resolve(undefined) : setTimeout(look, 5));
    look();
  });
  instance.allow([]);
  await heard(0);
  assert.equal((await delivery.post(message)).result, "blocked");
  instance.allow(channels);
  await heard(1);
  assert.equal((await delivery.post(message)).result, "delivered");
});

test("each refusal has its consequence", async () => {
  const place = { installationId: "n1", channelId: "c1" };
  const post = bot => botDelivery({ bot: () => bot, channel: "c1" }).post(message);
  const refusing = (code, details) => ({
    state: "ready", features: ["messages.send"], destinations: [place], send: async () => { throw new SendError(code, details); }
  });
  assert.equal((await post(null)).result, "retry", "not connected yet");
  assert.deepEqual(await post(refusing("rate_limited", { retryAfterMs: 5000 })),
    { result: "retry", why: "the bot has posted as much as it may for now", afterMs: 5000 });
  assert.equal((await post(refusing("timeout", { uncertain: true }))).result, "retry");
  assert.equal((await post(refusing("something_new"))).result, "retry");
  for (const code of ["invalid_message", "conflict"]) assert.equal((await post(refusing(code))).result, "refused", code);
  for (const code of ["unknown_installation", "not_permitted", "channel_not_allowed", "unsupported", "closed"])
    assert.equal((await post(refusing(code))).result, "blocked", code);
  const old = await post({ state: "ready", features: [], destinations: [] });
  assert.equal(old.result, "blocked");
  assert.match(old.why, /older than 0\.8\.0/, "not taken for an owner who chose no channel");
});

test("an uncertain message is sent again with the same key", async t => {
  const calls = [];
  const bot = {
    state: "ready", features: ["messages.send"], destinations: [{ installationId: "n1", channelId: "c1" }],
    async send(options) {
      calls.push(options);
      if (calls.length === 2) throw new SendError("timeout", { uncertain: true });
    }
  };
  const world = await World.create(t, { delivery: botDelivery({ bot: () => bot, channel: "c1" }) });
  await world.start();
  await world.pass(0);
  world.github.item(repo, { title: "through the bot" });
  await world.pass(3 * minute);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].key, calls[2].key);
  assert.equal(calls[1].text, calls[2].text);
  assert.notEqual(calls[0].key, calls[1].key);
  assert.ok(calls.every(({ key }) => /^[\x21-\x7e]{1,64}$/.test(key)));
});

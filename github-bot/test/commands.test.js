// Where /github answers, and how much it tells there. The answers themselves are in app.test.js.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createCommands } from "../src/commands.js";
import { Reader } from "../src/github/client.js";
import { hour, minute, repo, World } from "./helpers/world.js";

const other = "example/other";

/** The command with a clock the test moves by hand: `ask(channel, args)` gives the answer, or the reason of a decline. */
async function command(t, { config = {}, token } = {}) {
  const world = await World.create(t, { token, config: { repositories: [{ name: repo }, { name: other }], ...config } });
  await world.start();
  world.github.requests.length = 0;
  const lines = [];
  const say = (line, error) => { lines.push(`${line} ${error?.message ?? ""}`); };
  const { github } = createCommands({
    reader: new Reader(world.client), config: world.config, log: { info: say, warn: say, error: say }, now: () => world.now
  });
  const ask = async (channelId, args = {}) => {
    const answer = await github({ channelId, args });
    return typeof answer === "string" ? answer : answer.reason;
  };
  return { world, lines, ask, make: (name, isPrivate) => { world.github.repositories.get(name).info.private = isPrivate; } };
}

test("with commandChannels /github answers there in full and nowhere else", async t => {
  const { world, ask, make } = await command(t, { config: { botChannel: "reports", commandChannels: ["one", "two"] } });
  make(repo, true);
  for (const channel of ["other", "reports"]) assert.equal(await ask(channel), "I do not answer in this channel.");
  assert.equal(world.github.requests.length, 0, "a refusal costs nothing");
  for (const channel of ["one", "two"]) assert.match(await ask(channel), /example\/repo[^]*Open alerts[^]*example\/other[^]*Open alerts/);

  const nowhere = await command(t, { config: { commandChannels: [] } });
  assert.equal(await nowhere.ask("one"), "I do not answer in this channel.");
});

test("without commandChannels only botChannel hears about private repositories and alerts", async t => {
  const { ask, make } = await command(t, { config: { botChannel: "reports" } });
  make(repo, true);
  assert.match(await ask("reports"), /example\/repo[^]*Open alerts[^]*example\/other[^]*Open alerts/);
  assert.match(await ask("reports", { what: "prs", repo: "repo" }), /No open PRs/);

  assert.equal(await ask("other"), "**example/other**\nmain: no CI runs\nOpen PRs: 0");
  for (const topic of ["status", "prs", "ci"]) {
    assert.equal(await ask("other", { what: topic, repo: "repo" }), "I cannot tell about “repo” in this channel, only about: example/other");
    assert.equal(await ask("other", { what: topic, repo: "nothing" }), "I cannot tell about “nothing” in this channel, only about: example/other");
  }

  const closed = await command(t);
  closed.make(repo, true);
  closed.make(other, true);
  assert.equal(await closed.ask("other"), "I do not answer in this channel.", "nor is there a word about why");
});

test("a repository counts as public only while GitHub says so", async t => {
  const { world, lines, ask, make } = await command(t);
  assert.match(await ask("other", { what: "ci" }), /example\/repo/);
  make(repo, true);
  world.now += minute;
  assert.doesNotMatch(await ask("other", { what: "ci" }), /example\/repo/);

  make(repo, false);
  world.now += minute;
  assert.match(await ask("other", { what: "ci" }), /example\/repo/);
  world.now += minute;
  world.github.fail(/^\/repos\/[^/]+\/[^/]+$/, { status: 503 });
  assert.equal(await ask("other", { what: "ci" }), "I cannot tell: GitHub does not answer right now.");
  assert.match(lines.join("\n"), /only an old answer/);
});

test("without a token the name of a repository that GitHub does not show is not told", async t => {
  const { world, ask } = await command(t, { token: null });
  world.github.fail(/example\/repo/, { status: 404 });
  assert.equal(await ask("other", { what: "prs" }), "**example/other**\nNo open PRs");
  assert.equal(await ask("other", { what: "prs", repo: "repo" }), "I cannot tell about “repo” in this channel, only about: example/other");
  world.now += hour;
  world.github.requests.length = 0;
  await ask("other", { what: "prs", repo: "other" });
  assert.deepEqual(world.github.requests.filter(({ path }) => path === "/repos/example/other"), [], "asked for once in six hours");
});

import assert from "node:assert/strict";
import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { hour, minute, repo, World } from "./helpers/world.js";

const count = (messages, pattern) => messages.join("\n").match(new RegExp(pattern, "g"))?.length ?? 0;

test("a restart neither repeats nor loses anything", async t => {
  const world = await (await World.create(t)).watching();
  const { github } = world;
  github.item(repo, { title: "before" });
  assert.equal((await world.pass(3 * minute)).length, 1);
  // Away for a day, in which more happens than one page of GitHub's lists holds.
  for (let i = 0; i < 75; i++) {
    world.now += minute;
    github.item(repo, { title: `while away ${i}` });
    github.run(repo, { conclusion: i === 3 ? "failure" : "success", workflow: i === 3 ? 7 : 1, workflowName: i === 3 ? "Rare" : "Tests" });
  }
  await world.start();
  const messages = await world.pass(24 * hour);
  assert.equal(count(messages, "while away"), 75);
  assert.equal(count(messages, "before"), 0);
  assert.equal(count(messages, "“Rare” #1"), 1);
  await world.start();
  assert.deepEqual(await world.pass(hour), []);
});

test("a message whose receipt was lost is not posted twice, also over a restart", async t => {
  const world = await (await World.create(t)).watching();
  world.github.item(repo, { title: "once" });
  world.now += 3 * minute;
  await world.poll();
  // The server stores the message and the connection breaks before it says so.
  world.stellarr.next = ["drop"];
  await world.outbox.step();
  await world.outbox.step();
  assert.equal(world.stellarr.messages.length, 1);
  assert.match(await world.state(), /"attempts":1/);
  await world.start();
  await world.deliver();
  assert.equal(world.stellarr.messages.length, 1);
  assert.deepEqual(world.stellarr.posts.slice(-2).map(({ status }) => status), [0, 204]);
  assert.equal(new Set(world.stellarr.posts.slice(-2).map(({ key }) => key)).size, 1);
  assert.equal(world.store.state.outbox.message, null);
});

test("a message that never arrived is posted after a restart", async t => {
  const world = await (await World.create(t)).watching();
  world.github.item(repo, { title: "lost" });
  world.now += 3 * minute;
  await world.poll();
  world.stellarr.next = ["lost"];
  await world.outbox.step();
  await world.outbox.step();
  assert.equal(world.stellarr.messages.length, 0);
  await world.start();
  await world.deliver();
  assert.equal(count(world.stellarr.messages, "“lost”"), 1);
});

test("nothing new is asked for with a condition, and answered with 304", async t => {
  const world = await (await World.create(t)).watching();
  await world.pass(4 * minute);
  const lasting = async () => ({ ...JSON.parse(await world.state()), requests: null });
  const before = await lasting();
  world.github.requests.length = 0;
  await world.pass(4 * minute);
  assert.ok(world.github.requests.length >= 3);
  assert.ok(world.github.requests.every(({ status, headers }) => status === 304 && headers["if-none-match"]));
  assert.deepEqual(await lasting(), before);
  // The conditions survive a restart.
  await world.start();
  world.github.requests.length = 0;
  await world.pass(20 * minute);
  assert.ok(world.github.requests.filter(({ path }) => path !== `/repos/${repo}`).every(({ status }) => status === 304));
});

for (const [name, fault, wait] of [
  ["429 with Retry-After", { status: 429, headers: { "Retry-After": "300" } }, 5 * minute],
  ["403 with an empty hour", now => ({ status: 403, headers: { "X-RateLimit-Limit": "5000", "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": String(now / 1000 + 1800) } }), 30 * minute],
  ["a secondary limit without a time", { status: 403, body: '{"message":"You have exceeded a secondary rate limit"}' }, minute]
]) {
  test(`GitHub's limit is waited out: ${name}`, async t => {
    const world = await (await World.create(t)).watching();
    world.github.item(repo, { title: "late" });
    world.now += 3 * minute;
    world.github.fail(/./, { ...(typeof fault === "function" ? fault(world.now) : fault), times: 1 });
    const next = await world.poll();
    assert.equal(world.github.requests.length, 1, "one refusal is enough");
    assert.ok(next >= world.now + wait && next <= world.now + wait + 2000, String(next - world.now));
    assert.deepEqual(await world.pass(wait - 1000), []);
    assert.equal(world.github.requests.length, 1);
    assert.equal(count(await world.pass(3000), "“late”"), 1);
  });
}

test("secondary limits in a row are waited out longer each time", async t => {
  const world = await (await World.create(t)).watching();
  world.github.fail(/./, { status: 403, body: "secondary rate limit" });
  const waits = [];
  world.now += 3 * minute;
  for (let i = 0; i < 4; i++) {
    const next = await world.poll();
    waits.push((next - world.now) / minute);
    world.now = next;
  }
  assert.deepEqual(waits, [1, 2, 4, 8]);
});

test("the last part of an hour shared with others is left to them", async t => {
  const world = await (await World.create(t)).watching();
  world.github.extra = { "X-RateLimit-Limit": "5000", "X-RateLimit-Remaining": "90", "X-RateLimit-Reset": String(world.now / 1000 + 20 * 60) };
  world.now += 3 * minute;
  world.github.requests.length = 0;
  await world.poll();
  assert.equal(world.github.requests.length, 1);
});

test("an outage of GitHub only delays", async t => {
  const world = await (await World.create(t)).watching();
  world.github.fail(/./, { status: 502 });
  world.github.item(repo, { title: "during the outage" });
  const run = world.github.run(repo, { conclusion: "failure" });
  for (let i = 0; i < 30; i++) assert.deepEqual(await world.pass(2 * minute), []);
  assert.ok(world.github.requests.length < 80, `asked ${world.github.requests.length} times in an hour of outage`);
  assert.deepEqual(world.health.troubles, []);
  world.github.recover();
  world.github.fail(/./, { drop: true, times: 3 });
  world.github.close(world.github.item(repo, { title: "short-lived" }));
  const messages = await world.pass(20 * minute);
  messages.push(...await world.pass(20 * minute));
  assert.equal(count(messages, "“during the outage”"), 1);
  assert.equal(count(messages, "New issue #2 by ada, already closed: “short-lived”"), 1);
  assert.equal(count(messages, String(run.id)), 1);
});

test("an answer cut short in the middle of several leaves nothing half done", async t => {
  const world = await (await World.create(t)).watching();
  world.github.push(repo, { title: "feat: whole" });
  world.github.fail(/git\/commits/, { status: 500, times: 1 });
  assert.deepEqual(await world.pass(3 * minute), []);
  assert.equal(count(await world.pass(3 * minute), "“feat: whole”"), 1);
});

test("an outage of Stellarr only delays, and the bot asks for it less and less", async t => {
  const world = await (await World.create(t)).watching();
  world.stellarr.next = Array(500).fill(503);
  world.github.item(repo, { title: "first" });
  await world.pass(3 * minute);
  const before = world.stellarr.posts.length;
  for (let i = 0; i < 60; i++) await world.pass(minute);
  assert.ok(world.stellarr.posts.length - before <= 16, `posted ${world.stellarr.posts.length - before} times in an hour`);
  world.github.item(repo, { title: "second" });
  await world.pass(3 * minute);
  assert.deepEqual(world.health.troubles, []);
  world.stellarr.next = [];
  const messages = await world.pass(6 * minute);
  assert.equal(count(messages, "“first”"), 1);
  assert.equal(count(messages, "“second”"), 1);
  assert.equal(count(messages, "“second” \\("), 0, "minutes are not worth a time");
});

test("Retry-After of the webhook is kept to", async t => {
  const world = await (await World.create(t)).watching();
  world.stellarr.next = [{ status: 429, headers: { "Retry-After": "42" } }];
  world.github.item(repo, { title: "patience" });
  await world.pass(3 * minute);
  assert.equal(await world.outbox.step(), world.now + 42_000);
  assert.equal((await world.pass(30_000)).length, 0);
  assert.equal((await world.pass(12_000)).length, 1);
});

test("a webhook that is gone keeps the reports, shows as trouble and works again when it is back", async t => {
  const world = await (await World.create(t)).watching();
  world.stellarr.gone = true;
  world.github.item(repo, { title: "kept" });
  world.stellarr.posts.length = 0;
  await world.pass(3 * minute);
  assert.match(world.health.troubles.join(), /the webhook does not exist \(404\)/);
  for (let i = 0; i < 60; i++) await world.pass(minute);
  assert.ok(world.stellarr.posts.length <= 6);
  world.stellarr.gone = false;
  assert.equal(count(await world.pass(16 * minute), "“kept”"), 1);
  assert.deepEqual(world.health.troubles, []);
});

test("a full queue drops the oldest and says how many", async t => {
  const world = await (await World.create(t, { config: { queueLimit: 10 } })).watching();
  world.stellarr.next = Array(100).fill(503);
  world.github.item(repo, { title: "on its way" });
  await world.pass(3 * minute);
  for (let i = 0; i < 15; i++) world.github.item(repo, { title: `waiting ${i}` });
  await world.pass(3 * minute);
  await world.start();
  world.stellarr.next = [];
  const messages = await world.pass(6 * minute);
  assert.match(messages[0], /“on its way”/);
  assert.match(messages[1], /^5 older reports were left out: more were waiting than the queue holds\.\n\n\*\*example\/repo\*\*/);
  assert.equal(count(messages, "waiting \\d"), 10);
  assert.equal(count(messages, "waiting 4”"), 0);
  assert.equal(count(messages, "left out"), 1);
});

test("many reports fill several messages, each within the limit and the pace", async t => {
  const world = await (await World.create(t)).watching();
  for (let i = 0; i < 60; i++) world.github.item(repo, { title: `${i} ${"long title ".repeat(12)}` });
  const start = world.now;
  const messages = await world.pass(3 * minute);
  assert.equal(count(messages, "New issue"), 60);
  assert.ok(messages.length > 4 && messages.every(message => message.length <= 2000));
  assert.ok(world.now - start - 3 * minute >= (messages.length - 1) * 2000, "30 a minute at most");
});

test("a text the server refuses does not stop the ones behind it", async t => {
  const world = await (await World.create(t)).watching();
  world.stellarr.next = [400];
  world.github.item(repo, { title: "refused" });
  await world.pass(3 * minute);
  world.github.item(repo, { title: "next" });
  assert.equal(count(await world.pass(3 * minute), "“next”"), 1);
  assert.match(world.lines.join(""), /ERROR .*A message is lost/);
});

test("a token GitHub refuses is told once, shows as trouble, and nothing is lost", async t => {
  const world = await (await World.create(t)).watching();
  world.github.fail(/./, { status: 401, body: '{"message":"Bad credentials"}' });
  world.github.item(repo, { title: "unseen" });
  const messages = [...await world.pass(3 * minute)];
  await world.start();
  for (let i = 0; i < 10; i++) messages.push(...await world.pass(16 * minute));
  assert.deepEqual(messages, ["GitHub refuses my token: it has expired or was revoked. I see nothing new until it is replaced."]);
  assert.match(world.health.troubles.join(), /token/);
  world.github.recover();
  assert.equal(count(await world.pass(16 * minute), "“unseen”"), 1);
  assert.deepEqual(world.health.troubles, []);
});

test("the end of a token is announced a week ahead, once", async t => {
  const world = await (await World.create(t)).watching();
  world.github.extra = { "GitHub-Authentication-Token-Expiration": "2027-01-10 12:00:00 UTC" };
  assert.deepEqual(await world.pass(24 * hour), []);
  const messages = [];
  for (let i = 0; i < 12; i++) messages.push(...await world.pass(24 * hour));
  assert.deepEqual(messages, ["My GitHub token expires on Jan 10, 12:00 UTC. Replace it before that, or I will see nothing new."]);
});

test("what the token may not see is said once and asked for rarely", async t => {
  const world = await World.create(t);
  world.github.fail(/dependabot/, { status: 403, body: '{"message":"Resource not accessible by personal access token"}' });
  world.github.fail(/secret-scanning/, { status: 404 });
  await world.start();
  assert.match((await world.pass(0)).join(), /I cannot see: Dependabot alerts, secret scanning alerts\.$/);
  world.github.requests.length = 0;
  for (let i = 0; i < 24; i++) assert.deepEqual(await world.pass(15 * minute), []);
  assert.ok(world.github.requests.filter(({ path }) => /dependabot/.test(path)).length <= 6);
  world.github.recover();
  world.github.alert(repo, "dependabot");
  assert.deepEqual(await world.pass(hour), [], "alerts from before it could look are not news");
});

test("a repository that is not there is said once, and watched when it appears", async t => {
  const world = await World.create(t);
  const { repositories } = world.github;
  const kept = repositories.get(repo);
  repositories.clear();
  await world.start();
  assert.match((await world.pass(0)).join(), /I cannot see this repository: it does not exist, or my token has no access to it/);
  await world.start();
  assert.deepEqual(await world.pass(3 * hour), []);
  repositories.set(repo, kept);
  assert.match((await world.pass(hour + minute)).join(), /Watching from now on/);
});

test("without a token the hour never holds more than 55 requests, also over restarts", async t => {
  const names = ["one", "two", "three", "four", "five", "six"].map(name => ({ name: `example/${name}`, branches: ["dev"] }));
  const world = await World.create(t, { token: null, config: { repositories: names } });
  const { github } = world;
  const at = [];
  github.server.prependListener("request", () => at.push(world.now));
  await world.start();
  for (let i = 0; i < 12 * 60; i += 2) {
    if (i % 90 === 0) await world.start();
    if (i % 20 === 0) github.item("example/one", { title: `t${i}` });
    if (i % 50 === 0) github.push("example/two", { title: `t${i}` });
    await world.pass(2 * minute);
  }
  const busiest = Math.max(...at.map(end => at.filter(time => time > end - hour && time <= end).length));
  assert.ok(busiest <= 55, `${busiest} requests in one hour`);
  assert.ok(at.length > 12 * 25, `only ${at.length} requests in twelve hours`);
  assert.ok(github.requests.every(({ headers, path }) => !headers.authorization && !/alerts/.test(path)));
  const messages = world.stellarr.messages.join("\n");
  assert.equal(count([messages], "I cannot see: security alerts \\(they need a GitHub token\\)"), 6);
  assert.ok(count([messages], "New issue") >= 34);
});

test("X-Poll-Interval is kept to", async t => {
  const world = await World.create(t);
  world.github.extra = { "X-Poll-Interval": "600" };
  await world.watching();
  await world.pass(9 * minute);
  assert.equal(world.github.requests.length, 0);
  await world.pass(2 * minute);
  assert.ok(world.github.requests.length > 0);
});

test("a renamed repository is followed, on the same host only", async t => {
  const world = await (await World.create(t)).watching();
  world.github.fail(/issues/, { status: 301, headers: { Location: `${world.github.url}/moved` }, times: 1 });
  await world.pass(3 * minute);
  assert.ok(world.github.requests.some(({ path }) => path === "/moved"));
  world.github.recover();
  world.github.fail(/issues/, { status: 301, headers: { Location: `${world.stellarr.url}/elsewhere` } });
  world.stellarr.posts.length = 0;
  await world.pass(2 * hour);
  assert.equal(world.stellarr.posts.length, 0, "the token goes nowhere else");
});

test("a damaged state file is put aside, one from a newer version is left alone", async t => {
  const world = await (await World.create(t)).watching();
  await writeFile(join(world.folder, "state.json"), '{"version":1,"repos');
  await world.start();
  assert.match((await world.pass(0)).join(), /Watching from now on/);
  assert.deepEqual((await readdir(world.folder)).sort(), ["state.json", "state.json.damaged"]);
  await writeFile(join(world.folder, "state.json"), '{"version":2}');
  await assert.rejects(world.start(), /newer version/);
});

test("a state that cannot be written stops the posting and shows as trouble", async t => {
  const world = await (await World.create(t)).watching();
  world.github.item(repo, { title: "kept for later" });
  const { folder } = world.store;
  world.store.folder = join(folder, "gone");
  assert.deepEqual(await world.pass(3 * minute), []);
  assert.match(world.health.troubles.join(), /the state cannot be written/);
  world.store.folder = folder;
  assert.equal(count(await world.pass(3 * minute), "“kept for later”"), 1);
  assert.deepEqual(world.health.troubles, []);
});

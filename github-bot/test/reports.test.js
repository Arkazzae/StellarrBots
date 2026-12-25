import assert from "node:assert/strict";
import { test } from "node:test";
import { hour, minute, repo, World } from "./helpers/world.js";

const link = "https://github.com/example/repo";

test("the first start tells how things stand and none of the history", async t => {
  const world = await World.create(t, { config: { repositories: [{ name: repo, branches: ["dev"] }] } });
  const { github } = world;
  for (let i = 0; i < 40; i++) github.close(github.item(repo, { pull: i % 2 === 0, title: `old ${i}` }), { merged: true });
  github.release(repo, { tag: "v0.9.0" });
  github.run(repo, { conclusion: "failure", number: 7 });
  github.run(repo, { conclusion: "success", workflow: 2, workflowName: "Docs" });
  github.alert(repo, "code-scanning");
  github.alert(repo, "code-scanning");
  github.alert(repo, "dependabot");
  await world.start();
  assert.deepEqual(await world.pass(0), [
    "**example/repo**\nWatching from now on. Branches: main, dev. CI on main is failing now: “Tests” #7. Open alerts: code scanning 2, Dependabot 1."
  ]);
  assert.deepEqual(await world.pass(hour), []);
  await world.start();
  assert.deepEqual(await world.pass(hour), []);
});

test("each kind of event becomes one line with a plain link", async t => {
  const world = await (await World.create(t, { config: { reports: { stars: true } } })).watching();
  const { github } = world;
  world.now += minute;
  const pull = github.item(repo, { pull: true, title: "Add dark mode", draft: true });
  const issue = github.item(repo, { title: "Window flickers", author: "bob" });
  assert.deepEqual(await world.pass(10 * minute), [[
    "**example/repo**",
    `New PR #1 (draft) by ada: “Add dark mode” ${link}/pull/1`,
    `New issue #2 by bob: “Window flickers” ${link}/issues/2`
  ].join("\n")]);

  github.close(pull, { merged: true });
  github.close(issue, { reason: "not_planned" });
  const head = github.push(repo, { commits: 1, title: "Add dark mode (#1)" });
  assert.deepEqual(await world.pass(10 * minute), [[
    "**example/repo**",
    `PR #1 merged: “Add dark mode” ${link}/pull/1`,
    `Issue #2 closed as not planned: “Window flickers” ${link}/issues/2`,
    `main: 1 new commit, “Add dark mode (#1)” (Ada) ${link}/commit/${head.slice(0, 12)}`
  ].join("\n")]);

  const [from, to] = [head, github.push(repo, { commits: 5, title: "feat: more" })];
  github.release(repo, { tag: "v1.0.0", title: "First one" });
  github.release(repo, { tag: "v1.1.0-rc.1", prerelease: true });
  const run = github.run(repo, { conclusion: "failure", title: "feat: more" });
  github.alert(repo, "code-scanning", { title: "SQL injection", severity: "critical" });
  github.alert(repo, "dependabot", { title: "Prototype pollution", severity: "medium" });
  github.alert(repo, "secret-scanning", { title: "GitHub Personal Access Token" });
  const messages = await world.pass(20 * minute);
  assert.equal(messages.length, 1);
  assert.deepEqual(new Set(messages[0].split("\n")), new Set([
    "**example/repo**",
    `main: 5 new commits, the latest “feat: more” (Ada) ${link}/compare/${from.slice(0, 12)}...${to.slice(0, 12)}`,
    `**New release v1.0.0**: “First one” (Dec 25, 12:21 UTC) ${link}/releases/tag/v1.0.0`,
    `**New pre-release v1.1.0-rc.1** (Dec 25, 12:21 UTC) ${link}/releases/tag/v1.1.0-rc.1`,
    `**CI failed** on main: “Tests” #1, “feat: more” (Dec 25, 12:21 UTC) ${link}/actions/runs/${run.id}`,
    `New code scanning alert #1 (critical): “SQL injection” ${link}/security/code-scanning/1`,
    `New Dependabot alert #1 (medium): “left-pad: Prototype pollution” ${link}/security/dependabot/1`,
    `New secret scanning alert #1: “GitHub Personal Access Token” ${link}/security/secret-scanning/1`
  ]));
  assert.ok(!world.lines.join("").includes("the-secret-itself"));
  assert.ok(!(await world.state()).includes("the-secret-itself"));
});

test("a failing workflow is told once, and its first success after that", async t => {
  const world = await (await World.create(t)).watching();
  const { github } = world;
  github.run(repo, { conclusion: "success" });
  assert.deepEqual(await world.pass(minute), [], "a success after nothing is no news");

  github.run(repo, { conclusion: "failure", number: 2 });
  assert.match((await world.pass(minute)).join(), /CI failed\*\* on main: “Tests” #2/);
  github.run(repo, { conclusion: "failure", number: 3 });
  github.run(repo, { conclusion: "cancelled", number: 4 });
  assert.deepEqual(await world.pass(minute), []);
  github.run(repo, { conclusion: "timed_out", number: 1, workflow: 2, workflowName: "Nightly" });
  assert.match((await world.pass(minute)).join(), /CI timed out\*\* on main: “Nightly” #1/, "another workflow is another story");

  await world.start();
  const fixed = github.run(repo, { conclusion: "success", number: 5 });
  assert.deepEqual(await world.pass(minute), [`**example/repo**\nCI on main passes again after 2 failed runs: “Tests” #5 ${link}/actions/runs/${fixed.id}`]);
  github.run(repo, { conclusion: "success", number: 6 });
  assert.deepEqual(await world.pass(minute), []);
});

test("runs of pull requests, forks and other branches say nothing about a branch", async t => {
  const world = await (await World.create(t, { config: { repositories: [{ name: repo, branches: ["dev"] }] } })).watching();
  const { github } = world;
  github.run(repo, { conclusion: "failure", event: "pull_request" });
  github.run(repo, { conclusion: "failure", fork: true });
  github.run(repo, { conclusion: "failure", branch: "feature/x" });
  assert.deepEqual(await world.pass(minute), []);
  github.run(repo, { conclusion: "failure", branch: "dev" });
  assert.match((await world.pass(minute)).join(), /on dev/);
});

test("a repeated run counts, and so does one that took hours", async t => {
  const world = await (await World.create(t)).watching();
  const { github } = world;
  const slow = github.run(repo, { status: "in_progress", workflow: 9, workflowName: "Long" });
  const flaky = github.run(repo, { conclusion: "failure", number: 1 });
  assert.equal((await world.pass(minute)).length, 1);
  github.finish(flaky, "success", 2);
  assert.match((await world.pass(minute)).join(), /passes again: “Tests” #1/);

  // Sixty newer runs push the slow one off the page GitHub shows.
  for (let i = 0; i < 60; i++) {
    world.now += minute;
    github.run(repo, { conclusion: "success", number: i + 2 });
    if (i % 5 === 0) await world.pass(0);
  }
  github.finish(slow, "failure");
  assert.match((await world.pass(11 * minute)).join(), /CI failed\*\* on main: “Long” #1/);
});

test("an older run that fails after a newer one passed is told and leaves the branch good", async t => {
  const world = await (await World.create(t)).watching();
  const { github } = world;
  const slow = github.run(repo, { status: "in_progress", number: 1 });
  github.run(repo, { conclusion: "success", number: 2 });
  assert.deepEqual(await world.pass(minute), []);
  github.finish(slow, "failure");
  assert.match((await world.pass(minute)).join(), /#1, .*\(a newer run has already passed\)/);
  github.run(repo, { conclusion: "success", number: 3 });
  assert.deepEqual(await world.pass(minute), []);
});

test("a comment on something old is no news, reopening is", async t => {
  const world = await World.create(t);
  const { github } = world;
  const old = github.item(repo, { title: "Old one" });
  github.close(old);
  world.now += 30 * 24 * hour;
  await world.watching();
  world.now += hour;
  github.touch(old);
  assert.deepEqual(await world.pass(3 * minute), []);
  Object.assign(old, { state: "open", closed_at: null });
  github.touch(old);
  assert.deepEqual(await world.pass(3 * minute), [`**example/repo**\nIssue #1 reopened: “Old one” ${link}/issues/1`]);
  github.close(old);
  assert.equal((await world.pass(3 * minute)).length, 1);
});

test("a rewritten branch is called that, also when GitHub has lost the old commit", async t => {
  const world = await (await World.create(t)).watching();
  const { github } = world;
  github.push(repo, { status: "diverged", commits: 2, title: "one" });
  assert.match((await world.pass(3 * minute)).join(), /main: history rewritten \(force push\), now at “one”/);
  github.push(repo, { title: "two" });
  github.repositories.get(repo).compares.clear();
  assert.match((await world.pass(3 * minute)).join(), /main: history rewritten \(force push\), now at “two”/);
});

test("many alerts at once are one line", async t => {
  const world = await (await World.create(t)).watching();
  for (let i = 0; i < 36; i++) world.github.alert(repo, "code-scanning", { severity: i < 3 ? "critical" : i < 10 ? "high" : "low" });
  assert.deepEqual(await world.pass(16 * minute),
    [`**example/repo**\n36 new code scanning alerts, 10 of them high or critical ${link}/security/code-scanning`]);
});

test("a release counts when it is published, not when its draft is made", async t => {
  const world = await (await World.create(t)).watching();
  const draft = world.github.release(repo, { tag: "v2.0.0", draft: true });
  assert.deepEqual(await world.pass(24 * hour), []);
  Object.assign(draft, { draft: false, published_at: new Date(world.now).toISOString() });
  assert.match((await world.pass(11 * minute)).join(), /\*\*New release v2\.0\.0\*\*/);
});

test("stars are a number once a day, and only when it changed", async t => {
  const world = await (await World.create(t, { config: { reports: { stars: true }, starsAt: "09:00" } })).watching();
  const { info } = world.github.repositories.get(repo);
  info.stargazers_count = 4;
  assert.deepEqual(await world.pass(12 * hour), []);
  assert.deepEqual(await world.pass(9 * hour + minute), ["**example/repo**\nStars: 4 (+4)"]);
  assert.deepEqual(await world.pass(24 * hour), []);
  info.stargazers_count = 3;
  assert.deepEqual(await world.pass(24 * hour), ["**example/repo**\nStars: 3 (−1)"]);
});

test("a kind that is switched off is neither asked for nor told, for one repository or for all", async t => {
  const other = "example/other";
  const world = await (await World.create(t, {
    config: { reports: { push: false }, repositories: [{ name: repo, reports: { issues: false, security: false, releases: false } }, { name: other }] }
  })).watching();
  const { github } = world;
  world.now += minute;
  for (const name of [repo, other]) {
    github.item(name, { title: "issue" });
    github.item(name, { pull: true, title: "pull" });
    github.push(name, {});
    github.release(name, { tag: "v1" });
    github.alert(name, "dependabot");
  }
  const all = (await world.pass(20 * minute)).join("\n");
  assert.match(all, /repo\/pull\/2/);
  assert.doesNotMatch(all, /repo\/issues\/1/);
  assert.match(all, /other\/issues\/1/);
  assert.match(all, /other\/security\/dependabot\/1/);
  assert.doesNotMatch(all, /new commit/);
  const paths = github.requests.map(({ path }) => path);
  assert.ok(!paths.some(path => /example\/repo\/(releases|dependabot|code-scanning|secret-scanning)|git\/ref/.test(path)));
});

test("switching a kind on later starts from that moment", async t => {
  const world = await (await World.create(t, { config: { reports: { releases: false } } })).watching();
  world.github.release(repo, { tag: "v1" });
  await world.pass(hour);
  world.config = { ...world.config, repositories: world.config.repositories.map(item => ({ ...item, reports: { ...item.reports, releases: true } })) };
  await world.start();
  assert.deepEqual(await world.pass(minute), []);
  world.now += hour;
  world.github.release(repo, { tag: "v2" });
  assert.match((await world.pass(11 * minute)).join(), /v2/);
});

test("quiet hours hold everything back and then say when it happened", async t => {
  const world = await (await World.create(t, { config: { timeZone: "Europe/Paris", quietHours: { from: "22:00", to: "07:00" } } })).watching();
  // 23:00 in Paris.
  world.now = Date.parse("2026-12-25T22:00:00Z");
  world.github.item(repo, { title: "At night" });
  assert.deepEqual(await world.pass(3 * minute), []);
  assert.deepEqual(await world.pass(7 * hour), []);
  assert.deepEqual(await world.pass(57 * minute), [`**example/repo**\nNew issue #1 by ada: “At night” (Dec 25, 23:00) ${link}/issues/1`]);
});

test("events of a moment share a message, by repository", async t => {
  const other = "example/other";
  const world = await (await World.create(t, { config: { batchSeconds: 20, repositories: [{ name: repo }, { name: other }] } })).watching();
  await world.pass(30_000);
  world.stellarr.messages.length = 0;
  world.github.item(repo, { title: "one" });
  world.github.item(other, { title: "two" });
  world.github.item(repo, { title: "three" });
  assert.deepEqual(await world.pass(3 * minute), [], "the first one waits for company");
  assert.deepEqual(await world.pass(21_000), [
    `**example/repo**\nNew issue #1 by ada: “one” ${link}/issues/1\nNew issue #2 by ada: “three” ${link}/issues/2\n\n` +
    "**example/other**\nNew issue #1 by ada: “two” https://github.com/example/other/issues/1"
  ]);
});

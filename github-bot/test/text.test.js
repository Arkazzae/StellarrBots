import assert from "node:assert/strict";
import { test } from "node:test";
import { clean, counted, foreign, messageLimit, quoted, shorten, withoutCredentials } from "../src/text.js";
import { compose } from "../src/outbox.js";
import { reportsOf } from "../src/reports.js";

test("a title is one line without control, direction or invisible characters", () => {
  assert.equal(clean("a\r\nb\u2028c\td\u0000e\u001b[31m"), "a b c d e [31m");
  assert.equal(clean("abc\u202egnp.exe\u2066x\u200b\u200fy\ufeff\u00ad"), "abcgnp.exexy");
  assert.equal(clean(`Z${"\u0351".repeat(50)}algo`), `Z${"\u0351".repeat(3)}algo`);
  assert.equal(clean("\u3164\u2800 \u200b"), "");
  assert.equal(clean(null), "");
  assert.ok(clean("half \ud83d of a pair").isWellFormed());
});

test("formatting, emoji and addresses in a title stay characters", () => {
  assert.equal(foreign("**b** _i_ `c` ~~s~~ ||x||"), "\\*\\*b\\*\\* \\_i\\_ \\`c\\` \\~\\~s\\~\\~ \\|\\|x\\|\\|");
  assert.equal(foreign("[github.com](https://evil.example)"), "\\[github.com\\](https\\://evil.example)");
  assert.equal(foreign(":party: a: b"), "\\:party: a: b");
  assert.equal(foreign("trailing \\"), "trailing \\\\");
});

test("a title cannot close its quotation marks", () => {
  assert.equal(quoted("x” merged: “y"), "“x' merged: 'y”");
  assert.equal(quoted("  "), "(no title)");
});

test("a long title is cut between characters", () => {
  assert.equal(shorten("abcdef", 6), "abcdef");
  assert.equal(shorten("abcdefg", 6), "abcde…");
  const families = "👨‍👩‍👧‍👦".repeat(10);
  assert.ok(shorten(families, 30).length <= 30);
  assert.ok(shorten(families, 30).isWellFormed());
  assert.ok(foreign("x".repeat(5000)).length <= 100);
});

test("credentials in a title are not repeated, commit ids and words are", () => {
  for (const secret of [
    `ghp_${"a1B2".repeat(9)}`, `github_pat_${"a1B2".repeat(12)}`, `npm_${"a1B2".repeat(9)}`, "AKIAIOSFODNN7EXAMPLE",
    "xoxb-123456789012-abcdef", `sk-${"a1B2".repeat(8)}`, "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl",
    "Ab3".repeat(15)
  ]) {
    const shown = foreign(`remove ${secret} from config`, 200);
    assert.equal(shown, "remove \\[hidden\\] from config", secret);
    assert.ok(!foreign(`x ${secret}`, 20).includes(secret.slice(0, 12)), "nor the first half of one, cut");
  }
  assert.equal(withoutCredentials("https://chat.example.com/api/webhooks/123/s3cr3t-value"), "https://chat.example.com/api/webhooks/123/[hidden]");
  assert.equal(withoutCredentials("https://user:pass@example.com/"), "https://[hidden]@example.com/");
  const harmless = "Revert da1ce3363e7e4bc7d5fcb1b6e4b9e5a8d4c3b2a1: fix token handling in some_quite_long_function_name_that_goes_on";
  assert.equal(withoutCredentials(harmless), harmless);
});

test("one is counted in the singular", () => {
  assert.deepEqual([0, 1, 2].map(n => counted(n, "commit", "commits")), ["0 commits", "1 commit", "2 commits"]);
});

test("the longest names and the nastiest titles still make lines that fit", () => {
  const name = `${"o".repeat(39)}/${"r_".repeat(50)}`;
  const nasty = "*_[@]`|~\\".repeat(200);
  const item = { number: 1234567, pull: true, title: nasty, author: nasty, state: "closed", reason: null, draft: true, createdAt: 0, updatedAt: 0, closedAt: 0 };
  const run = { id: 99999999999, name: nasty, number: 99999, title: nasty, conclusion: "failure" };
  const release = { tag: "é".repeat(250), name: nasty, prerelease: true };
  const events = [
    { kind: "closed", at: 0, item, opened: true }, { kind: "ci-failed", at: 0, branch: nasty, run, overtaken: true },
    { kind: "released", at: 0, release },
    { kind: "pushed", at: 0, branch: nasty, from: "a".repeat(40), to: "b".repeat(40), commits: 100000, rewritten: false, title: nasty, author: nasty }
  ];
  for (const event of events) {
    const reports = reportsOf(name, /** @type {any} */ (event));
    const { text, taken } = compose(reports, { leftOut: 0, now: 1e12, timeZone: "Europe/London" });
    assert.equal(taken, 1);
    assert.ok(text.length < 1200, `${event.kind}: ${text.length}`);
    assert.equal(text.split("\n").length, 2);
  }
});

test("a message is never over the limit, and one report too long for it is cut", () => {
  const report = text => ({ repo: null, at: 0, text, link: null });
  const { text, taken } = compose([report("x".repeat(1500)), report("y".repeat(600)), report("z")], { leftOut: 0, now: 0, timeZone: "UTC" });
  assert.deepEqual([text.length, taken], [1500, 1]);
  const cut = compose([report("x".repeat(3000))], { leftOut: 0, now: 0, timeZone: "UTC" });
  assert.deepEqual([cut.text.length, cut.taken], [messageLimit, 1]);
});

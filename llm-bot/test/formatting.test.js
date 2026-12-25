import assert from "node:assert/strict";
import { test } from "node:test";
import { split, toStellarr } from "../src/formatting.js";

const cases = {
  "a heading becomes a bold line": ["# Title\n\n## **Second** part ##\ntext", "**Title**\n\n**Second part**\ntext"],
  "a hash in the middle or without a space is no heading": ["issue #12\n#tag", "issue #12\n#tag"],
  "bullets, also inside each other and with boxes": ["- one\n  * two\n\t+ three\n- [ ] open\n- [x] done", "• one\n  • two\n  • three\n☐ open\n☑ done"],
  "numbered lists stay": ["1. one\n2. two\n   - inside", "1. one\n2. two\n   • inside"],
  "a line of dashes goes": ["above\n\n---\n\nbelow\n***", "above\n\nbelow"],
  "a labelled link shows its text and its address": [
    "See [the guide](https://example.com/a_(b)), <https://example.com/c> and ![a cat](https://example.com/cat.png \"Cat\").",
    "See the guide (https://example.com/a_(b)), https://example.com/c and a cat (https://example.com/cat.png)."],
  "a link that shows its own address is written once": ["[example.com/x](https://example.com/x/) [https://example.com](https://example.com)", "https://example.com/x/ https://example.com"],
  "a link inside a document leaves its text": ["[below](#usage) and [here](docs/a.md)", "below and here"],
  "a table becomes an aligned block of code": [
    "Prices:\n\n| Fruit | Price | **Note** |\n|:--|--:|:-:|\n| Apple | 1.20 | `a|b` |\n| Dragon fruit | 12 | [shop](https://example.com) |\n| Żur | \\| |\nafter",
    "Prices:\n\n```\nFruit         Price  Note\n------------  -----  --------------------------\nApple          1.20  a|b\nDragon fruit     12  shop (https://example.com)\nŻur               |\n```\nafter"],
  "a line with a pipe is no table": ["a | b\nc | d", "a | b\nc | d"],
  "nothing changes inside code": [
    "Use `[a](https://b.example)` and ``- `x` ``:\n```md\n# Title\n- item\n| a | b |\n|---|---|\n\n\n[a](https://b.example)\n```\n- after",
    "Use `[a](https://b.example)` and ``- `x` ``:\n```md\n# Title\n- item\n| a | b |\n|---|---|\n\n\n[a](https://b.example)\n```\n• after"],
  "a block of code in a list moves to the start of the line": ["1. Run:\n   ```sh\n   make\n     deep\n   ```\n2. Done", "1. Run:\n```sh\nmake\n  deep\n```\n2. Done"],
  "tildes and a longer fence become backticks": ["~~~~js\n```\nx\n```\n~~~~", "````js\n```\nx\n```\n````"],
  "a block that was cut short is closed": ["```js\nlet a", "```js\nlet a\n```"],
  "more than one empty line outside code is one": ["a\n\n\n\nb  \n", "a\n\nb"],
  "what Stellarr formats stays": ["**b** *i* _i_ ~~s~~ ||x|| `c` https://example.com/__init__.py", "**b** *i* _i_ ~~s~~ ||x|| `c` https://example.com/__init__.py"],
  "breaks in HTML are breaks": ["one<br>two<br/>three", "one\ntwo\nthree"],
  "math and quotes stay as they are": ["> said\n2 * 3 * 4 = 24", "> said\n2 * 3 * 4 = 24"]
};
for (const [name, [markdown, expected]] of Object.entries(cases)) test(name, () => assert.equal(toStellarr(markdown), expected));

test("Windows line ends and strange input do no harm", () => {
  assert.equal(toStellarr("# a\r\n- b\r\n"), "**a**\n• b");
  assert.equal(toStellarr(""), "");
  for (const text of ["[".repeat(20_000), "|".repeat(20_000) + "\n|-", "`".repeat(20_001), "**".repeat(10_000), "[a](".repeat(5000), "| a ".repeat(5000) + "\n" + "|-".repeat(5000)]) {
    const start = performance.now();
    toStellarr(text);
    assert.ok(performance.now() - start < 1500, `${text.slice(0, 8)}… took ${performance.now() - start} ms`);
  }
});

// --- split ------------------------------------------------------------------------------------

/** The text of the parts without the fences that the cut added. */
const lines = parts => parts.join("\n").split("\n").filter(line => !line.startsWith("```")).join("\n");

test("a text is cut between paragraphs, then lines, sentences, words and characters", () => {
  assert.deepEqual(split("short", 100), ["short"]);
  assert.deepEqual(split("  ", 100), []);
  assert.deepEqual(split(`${"a".repeat(60)}\n\n${"b".repeat(20)}\n${"c".repeat(60)}`, 100), ["a".repeat(60), `${"b".repeat(20)}\n${"c".repeat(60)}`]);
  assert.deepEqual(split(`${"a".repeat(60)}\n${"b".repeat(60)}`, 100), ["a".repeat(60), "b".repeat(60)]);
  assert.deepEqual(split(`${"word ".repeat(12)}end. ${"more ".repeat(12)}`, 100), [`${"word ".repeat(12)}end.`, "more ".repeat(12).trim()]);
  assert.deepEqual(split("word ".repeat(30), 100), ["word ".repeat(20).trim(), "word ".repeat(10).trim()]);
  assert.deepEqual(split("x".repeat(250), 100).map(part => part.length), [100, 100, 50]);
  // A family is one character of eleven units.
  for (const part of split("👨‍👩‍👧‍👦".repeat(30), 100)) assert.match(part, /^(?:👨‍👩‍👧‍👦)+$/u);
});

test("the first part may be longer than the others", () => {
  assert.deepEqual(split("x".repeat(500), 300, 100).map(part => part.length), [300, 100, 100]);
});

test("a block of code that is cut is closed and opened again", () => {
  const code = Array.from({ length: 40 }, (_, at) => `  line ${at}`);
  const parts = split(`Before\n\`\`\`js\n${code.join("\n")}\n\`\`\`\nAfter`, 200);
  assert.ok(parts.length > 2);
  for (const part of parts) {
    assert.ok(part.length <= 200, `${part.length}`);
    assert.equal(part.match(/^```/gm)?.length, 2, part);
  }
  for (const part of parts.slice(1)) assert.ok(part.startsWith("```js\n  line"), part);
  assert.equal(lines(parts), ["Before", ...code, "After"].join("\n"));
});

test("whatever the text and the limit, the parts fit, end and lose nothing", () => {
  let seed = 7;
  const random = most => (seed = seed * 48271 % 2147483647) % most;
  const pieces = ["word ", "Sentence. ", "\n", "\n\n", "```js\n", "```\n", "````\n", "x".repeat(150), "żółć ", "👨‍👩‍👧‍👦", "    ", "`a` "];
  for (let round = 0; round < 400; round++) {
    const text = toStellarr(Array.from({ length: random(120) }, () => pieces[random(pieces.length)]).join(""));
    const limit = 200 + random(300);
    const parts = split(text, limit);
    for (const part of parts) {
      assert.ok(part.length <= limit, `round ${round}: ${part.length} > ${limit}`);
      assert.notEqual(part.trim(), "");
    }
    const letters = value => value.replace(/[\s`]|^`+js$/gm, "").replaceAll("js", "");
    assert.equal(letters(parts.join("\n")), letters(text), `round ${round}`);
  }
});

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { startTestInstance } from "@stellarr/sdk/bots/testing";
import { apiFault } from "../src/addresses.js";
import { ConfigError, loadSettings, parseConfig } from "../src/config.js";
import { kindOf, sniff } from "../src/files.js";
import { manifestOf } from "../src/manifest.js";
import { withoutCredentials } from "../src/text.js";
import { fill, longestText, texts } from "../src/texts.js";

const model = { name: "gemini", provider: "gemini", model: "gemini-helium" };
const faultsOf = value => {
  try { parseConfig(value); return []; }
  catch (error) { return error instanceof ConfigError ? error.faults : assert.fail(error); }
};

test("a list of models is all it needs", () => {
  const config = parseConfig({ models: [model] });
  assert.deepEqual(config.models, [{
    ...model, baseUrl: "https://generativelanguage.googleapis.com", keyVariable: "GEMINI_API_KEY", thinking: null, maxOutputTokens: 8192, contextTokens: 16384, accepts: null
  }]);
  assert.equal(config.timeZone, "UTC");
});

test("the examples in the repository are right", async () => {
  const text = await readFile(new URL("../config.example.json", import.meta.url), "utf8");
  assert.deepEqual(faultsOf(JSON.parse(text)), []);
  const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
  const blocks = [...readme.matchAll(/```json\n([^]*?)```/g)].map(([, block]) => JSON.parse(block.trim().startsWith('"') ? `{${block}}` : block));
  assert.ok(blocks.length > 0);
  for (const block of blocks) assert.deepEqual(faultsOf({ models: [model], ...block }), [], JSON.stringify(block));
  const [, table] = readme.split("| Key | In English |\n| --- | --- |\n");
  assert.equal(table.split("\n\n")[0], Object.entries(texts).map(([key, text]) => `| \`${key}\` | ${text} |`).join("\n"));
});

test("the texts can be replaced one by one", () => {
  const config = parseConfig({ models: [model], texts: { reset: " Vergessen. " } });
  assert.deepEqual(config.texts, { ...texts, reset: "Vergessen." });
  assert.deepEqual(faultsOf({ models: [model], texts: { resett: "Vergessen.", key: "", model: "two\nlines", busy: "x".repeat(201), paid: 7 } }).map(fault => fault.split(/(?<=:)/)[0]),
    ["texts.resett:", "texts.model:", "texts.busy:", "texts.paid:", "texts.key:"].toSorted((a, b) => order(a) - order(b)));
  assert.match(faultsOf({ models: [model], texts: { resett: "x" } })[0], /^texts\.resett: unknown field\. Known ones: later, reset, /);
  for (const [name, text] of Object.entries(texts)) assert.ok(text.length <= longestText, name);
  assert.equal(fill("{a} and {b} and {a}", { a: 1 }), "1 and {b} and 1");

  /** Unknown names first, then the order of texts.js. */
  function order(fault) { return Object.keys(texts).indexOf(fault.replace(/^texts\.|:$/g, "")); }
});

test("every mistake is named, and no value that may be a key is repeated", () => {
  const faults = faultsOf({
    models: [
      { name: "a", provider: "gemini", model: "x", apiKeyVariable: "sk-0123456789abcdef" }, { name: "A", provider: "nobody", model: "x" },
      { name: "b", provider: "compatible", model: "x" }, { name: "c", provider: "compatible", model: "x", baseUrl: "http://llm.example.com/v1" },
      { name: "d", provider: "ollama", model: "x", thinking: 7, accepts: ["film"], maxOutputTokens: 1 }
    ],
    channels: { "a-channel": "nobody" }, answerSeconds: 1000, limits: { perDay: 0, perYear: 1 }, colour: "blue"
  });
  const expected = [/^colour: unknown field/, /^models\[0\]\.apiKeyVariable: .*not the key itself/, /^models\[1\]\.provider: expected one of gemini, /, /^models\[1\]\.name: another model/,
    /^models\[2\]\.baseUrl: missing/, /^models\[3\]\.baseUrl: http:\/\/ is accepted only/, /^models\[4\]\.thinking/, /^models\[4\]\.accepts/, /^models\[4\]\.maxOutputTokens/,
    /^channels\.a-channel: there is no model/, /^answerSeconds/, /^limits\.perYear: unknown/, /^limits\.perDay/];
  assert.equal(faults.length, expected.length, faults.join("\n"));
  for (const pattern of expected) assert.ok(faults.some(fault => pattern.test(fault)), `${pattern}\n${faults.join("\n")}`);
  assert.doesNotMatch(faults.join(), /0123456789abcdef/);
  assert.match(faultsOf(null).join(), /expected an object/);
});

test("the address of an API is encrypted or in one's own network", () => {
  for (const good of ["https://openrouter.ai/api/v1", "http://localhost:11434", "http://ollama:11434", "http://127.0.0.1:1234/v1", "http://10.0.0.5:8000/v1", "http://[::1]:1", "http://host.docker.internal:11434"])
    assert.equal(apiFault(good), null, good);
  for (const bad of ["http://api.example.com/v1", "ftp://ollama", "nonsense", "https://user:secret@example.com", "https://example.com/?key=1", "http://8.8.8.8", "http://localhost.example.com"])
    assert.notEqual(apiFault(bad), null, bad);
});

test("each model brings its own key, from a variable or a file", async t => {
  const folder = await mkdtemp(join(tmpdir(), "llm-bot-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "config.json");
  await writeFile(path, JSON.stringify({ models: [
    model, { ...model, name: "second" }, { name: "local", provider: "ollama", model: "gemma4" },
    { name: "router", provider: "compatible", model: "x", baseUrl: "https://openrouter.ai/api/v1", apiKeyVariable: "ROUTER_KEY" }
  ] }));
  await writeFile(join(folder, "key"), "k-router\n");
  const base = { CONFIG_FILE: path, STELLARR_URL: "https://chat.example.com", STELLARR_BOT_TOKEN: "credential" };
  const { keys, manifest } = loadSettings({ ...base, GEMINI_API_KEY: "k-gemini", ROUTER_KEY_FILE: join(folder, "key") });
  assert.deepEqual(Object.entries(keys).map(([name, key]) => [name, key?.reveal()]), [["GEMINI_API_KEY", "k-gemini"], ["ROUTER_KEY", "k-router"]]);
  assert.equal(JSON.stringify(keys), '{"GEMINI_API_KEY":"***","ROUTER_KEY":"***"}');
  assert.equal(JSON.parse(manifest).id, "llm-bot");

  const missing = () => loadSettings({ ...base, GEMINI_API_KEY: "a", GEMINI_API_KEY_FILE: join(folder, "key"), ROUTER_KEY: "  " });
  assert.throws(missing, error => /GEMINI_API_KEY: set either/.test(error.message) && /ROUTER_KEY: missing, the model “router” needs this key/.test(error.message));
  // A trial needs no Stellarr.
  loadSettings({ CONFIG_FILE: path, GEMINI_API_KEY: "a", ROUTER_KEY: "b" }, { trial: true });
  await writeFile(path, '{ "models": [ sk-secret');
  assert.throws(() => loadSettings(base), error => /not valid JSON/.test(error.message) && !/sk-secret/.test(error.message));
});

test("the ready manifest is what manifest.js writes for 0.8.0, and Stellarr takes it", async t => {
  const ready = JSON.parse(await readFile(new URL("../stellarr.bot.json", import.meta.url), "utf8"));
  assert.deepEqual(ready, manifestOf({ id: "llm-bot", name: "LLM Bot", old: true }));
  // The instance of the SDK refuses a manifest that breaks a rule.
  const instance = await startTestInstance({ manifest: ready });
  t.after(() => instance.close());
  const later = manifestOf({ id: "robin", name: "Robin" });
  assert.deepEqual(later.permissions, ["commands.respond", "messages.send", "mentions.respond", "history.read", "direct.respond"]);
  assert.equal(later.version, "1.1.0");
  assert.ok(Buffer.byteLength(later.description) <= 240);
});

test("manifest.js on the command line", async t => {
  const folder = await mkdtemp(join(tmpdir(), "llm-bot-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const run = (...args) => promisify(execFile)(process.execPath, [fileURLToPath(new URL("../src/manifest.js", import.meta.url)), ...args]);
  const out = join(folder, "robin.json");
  assert.match((await run("--id", "robin", "--name", "Robin", "--for", "0.8.0", "--out", out)).stdout, /@robin, for Stellarr 0\.8\.0/);
  assert.deepEqual(JSON.parse(await readFile(out, "utf8")), manifestOf({ id: "robin", name: "Robin", old: true }));
  for (const target of ["0.8", "0.8.0"]) assert.deepEqual(JSON.parse((await run("--id", "robin", "--name", "Robin", "--for", target, "--out", "-")).stdout).permissions.length, 2);
  for (const args of [[], ["--for", "0.8.1"]])
    assert.deepEqual(JSON.parse((await run("--id", "robin", "--name", "Robin", "--version", "2.0.0", ...args, "--out", "-")).stdout), manifestOf({ id: "robin", name: "Robin", version: "2.0.0" }));
  await assert.rejects(run("--id", "R", "--name", ""), ({ code, stderr }) => code === 2 && /--id: /.test(stderr) && /--name: /.test(stderr));
});

test("a file is what its first bytes say", () => {
  const is = (start, type = "") => sniff(Buffer.from(start, "latin1"), type)?.type ?? null;
  assert.equal(is("\x89PNG\r\n\x1a\n"), "image/png");
  assert.equal(is("\xff\xd8\xff\xe0"), "image/jpeg");
  assert.equal(is("GIF89a"), "image/gif");
  assert.equal(is("RIFF\0\0\0\0WEBP"), "image/webp");
  assert.equal(is("\0\0\0\x18ftypheic"), "image/heic");
  assert.equal(is("%PDF-1.7"), "application/pdf");
  assert.equal(is("RIFF\0\0\0\0WAVE"), "audio/wav");
  assert.equal(is("ID3\x04"), "audio/mpeg");
  assert.equal(is("\xff\xfb\x90"), "audio/mpeg");
  assert.equal(is("\xff\xf1\x50"), "audio/aac");
  assert.equal(is("OggS", "audio/ogg"), "audio/ogg");
  assert.equal(is("OggS", "video/ogg"), null);
  assert.equal(is("\0\0\0\x18ftypisom", "video/mp4"), null);
  assert.equal(is("hello"), null);
  const kinds = { "a.PDF": "pdf", "a.ts": "text", "a.png": "file", "Makefile": "file" };
  for (const [name, kind] of Object.entries(kinds)) assert.equal(kindOf({ name, type: "application/octet-stream" }), kind);
  assert.equal(kindOf({ name: "x", type: "image/svg+xml" }), "text");
});

test("what looks like a key never gets into the log", () => {
  const text = `Incorrect API key provided: sk-proj-${"a1B2".repeat(8)}, AIza${"b3C4".repeat(8)}, sk-abcd****wxyz. https://ada:secret@example.com`;
  assert.equal(withoutCredentials(text), "Incorrect API key provided: [hidden], [hidden], [hidden]. https://[hidden]@example.com");
});

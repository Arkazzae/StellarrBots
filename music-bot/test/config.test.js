import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadSettings, parseConfig } from "../src/config.js";
import { temporary } from "./helpers/tones.js";

const faultsOf = work => {
  try { work(); } catch (error) {
    assert.ok(error instanceof ConfigError, String(error));
    return error.faults;
  }
  return [];
};
const read = name => readFile(new URL(`../${name}`, import.meta.url), "utf8");

test("the example is valid, and yt-dlp is off in it", async () => {
  const config = parseConfig(JSON.parse(await read("config.example.json")));
  assert.equal(config.library?.folder, "/music");
  assert.equal(config.ytdlp.enabled, false);
});

test("an empty configuration takes links and nothing else", () => {
  const config = parseConfig({});
  assert.deepEqual([config.library, config.links.enabled, config.links.trustedHosts, config.ytdlp.enabled, config.spotify], [null, true, [], false, true]);
  assert.deepEqual([config.bitrate, config.loudness, config.volume, config.skip], [128, -16, 100, "anyone"]);
  assert.equal(parseConfig({ loudness: false }).loudness, null);
});

test("every fault is named at once", () => {
  const faults = faultsOf(() => parseConfig({
    library: { folder: "music" }, links: { enabled: "yes", trustedHosts: ["http://radio.lan"] }, ytdlp: { sites: ["vimeo"], cookiesFile: "cookies.txt" }, spotify: 1, bitrate: 320,
    loudness: 0, volume: 200, skip: "admins", leaveAfterMinutes: 0, limits: { queue: 1.5, songs: 3 }, colour: "red"
  }));
  for (const start of ["library.folder:", "links.enabled:", "links.trustedHosts:", "ytdlp.sites:", "ytdlp.cookiesFile:", "spotify:", "bitrate:", "loudness:", "volume:", "skip:",
    "leaveAfterMinutes:", "limits.queue:", "limits.songs:", "colour:"]) assert.ok(faults.some(fault => fault.startsWith(start)), `${start} in\n${faults.join("\n")}`);
  for (const wrong of [[], null, "text", { library: {} }, { library: [] }, { ytdlp: { sites: [] } }]) assert.ok(faultsOf(() => parseConfig(wrong)).length > 0, JSON.stringify(wrong));
});

test("the credential comes from a variable or a file, and no message repeats it", async t => {
  const folder = await temporary(t);
  await writeFile(join(folder, "credential"), "s3cr3t-credential\n");
  await writeFile(join(folder, "empty"), "\n");
  await writeFile(join(folder, "wrong.json"), '{\n"volume": s3cr3t }');
  const base = { STELLARR_URL: "https://chat.example.com" };
  const settings = loadSettings({ ...base, STELLARR_BOT_TOKEN_FILE: join(folder, "credential"), CONFIG_FILE: "" });
  assert.equal(settings.credential?.reveal(), "s3cr3t-credential");
  assert.deepEqual([settings.dataDir, settings.healthPort, settings.allowPlaintext], ["/data", 8379, false]);
  assert.doesNotMatch(JSON.stringify(settings), /s3cr3t/);

  const secret = { STELLARR_BOT_TOKEN: "s3cr3t-credential" };
  for (const [env, words] of [
    [{}, /^STELLARR_BOT_TOKEN: .*missing.*\nSTELLARR_URL: .*missing/], [{ ...base, STELLARR_BOT_TOKEN_FILE: join(folder, "empty") }, /is empty/],
    [{ ...base, STELLARR_BOT_TOKEN_FILE: join(folder, "none") }, /cannot be read \(ENOENT\)/], [{ ...base, ...secret, STELLARR_BOT_TOKEN_FILE: join(folder, "credential") }, /not both/],
    [{ ...base, STELLARR_BOT_TOKEN: "s3cr3t with spaces" }, /no spaces/], [{ ...secret, STELLARR_URL: "http://chat.example.com" }, /STELLARR_URL:/],
    [{ ...base, ...secret, HEALTH_PORT: "none" }, /HEALTH_PORT/], [{ ...base, ...secret, CONFIG_FILE: join(folder, "none.json") }, /Configuration: the file/],
    [{ ...base, ...secret, CONFIG_FILE: join(folder, "wrong.json") }, /not valid JSON/]
  ]) {
    const faults = faultsOf(() => loadSettings(env)).join("\n");
    assert.match(faults, words);
    assert.doesNotMatch(faults, /s3cr3t/);
  }
  assert.equal(loadSettings({ STELLARR_ALLOW_PLAINTEXT: "true", STELLARR_URL: "http://localhost:8080", ...secret }).allowPlaintext, true);
});

test("the README names every setting, every command and every variable", async () => {
  const text = await read("README.md");
  const names = Object.entries(parseConfig({ library: { folder: "/music" } })).flatMap(([name, value]) => (value && typeof value === "object" ? Object.keys(value).map(inner => `${name}.${inner}`) : [name]));
  for (const name of names) assert.ok(text.includes(`\`${name}\``), name);
  for (const { name } of JSON.parse(await read("stellarr.bot.json")).commands) assert.ok(text.includes(`\`/${name}`), name);
  for (const name of new Set((await read("src/config.js")).match(/"(STELLARR_[A-Z_]+|[A-Z]+_[A-Z]+)"/g))) assert.ok(text.includes(`\`${name.slice(1, -1)}\``), name);
});

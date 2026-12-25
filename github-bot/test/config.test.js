import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { instanceFault, webhookAddress } from "../src/addresses.js";
import { ConfigError, loadSettings, parseConfig } from "../src/config.js";

const webhook = "https://chat.example.com/api/webhooks/11111111-2222/s3cr3t-value-of-hook";
const faultsOf = work => {
  try { work(); } catch (error) {
    assert.ok(error instanceof ConfigError, String(error));
    return error.faults;
  }
  return [];
};

async function folder(t, files) {
  const path = await mkdtemp(join(tmpdir(), "github-bot-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) await writeFile(join(path, name), text);
  return path;
}

test("the example is valid and holds placeholders only", async () => {
  const text = await readFile(new URL("../config.example.json", import.meta.url), "utf8");
  const config = parseConfig(JSON.parse(text), { token: true });
  assert.ok(config.repositories.every(({ name }) => name.startsWith("example/")));
});

test("one repository is enough, the rest has defaults that depend on the token", () => {
  const config = parseConfig({ repositories: [{ name: "example/repo" }] }, { token: false });
  assert.deepEqual(config.repositories[0].reports, { ci: true, pulls: true, issues: true, releases: true, security: true, push: true, stars: false });
  assert.deepEqual([config.delivery, config.timeZone, config.requestsPerHour], ["bot", "UTC", 50]);
  assert.deepEqual([config.botChannel, config.commandChannels], [null, null]);
  assert.equal(parseConfig({ repositories: [{ name: "example/repo" }] }, { token: true }).requestsPerHour, 600);
  assert.equal(faultsOf(() => parseConfig({ repositories: [{ name: "example/repo" }], requestsPerHour: 60 }, { token: false })).length, 1);
});

test("every fault is named at once", () => {
  const faults = faultsOf(() => parseConfig({
    repositories: [{ name: "example" }, { name: "example/repo", branches: ["a b"], reports: { ci: "yes", cd: true } }, { name: "Example/Repo" }, {}],
    timeZone: "Mars/Base", quietHours: { from: "25:00" }, queueLimit: 1, delivery: "mail", colour: "red",
    botChannel: "#general", commandChannels: "general"
  }, { token: true }));
  for (const start of ["colour:", "repositories[0].name:", "repositories[1].branches:", "repositories[1].reports.ci:", "repositories[1].reports.cd:",
    "repositories[2].name:", "repositories[3].name:", "timeZone:", "quietHours.from:", "quietHours:", "queueLimit:", "delivery:", "botChannel:", "commandChannels:"])
    assert.ok(faults.some(fault => fault.startsWith(start)), `${start} in\n${faults.join("\n")}`);
  assert.ok(faultsOf(() => parseConfig([], { token: true })).length > 0);
  assert.ok(faultsOf(() => parseConfig(null, { token: true })).length > 0);
});

test("credentials come from variables or files, empty ones count as none", async t => {
  const path = await folder(t, { "config.json": '\ufeff{"repositories":[{"name":"example/repo"}]}', credential: "s3cr3t-credential\n", empty: "\n" });
  const base = { CONFIG_FILE: join(path, "config.json"), STELLARR_URL: "https://chat.example.com" };
  const settings = loadSettings({ ...base, STELLARR_BOT_TOKEN_FILE: join(path, "credential"), GITHUB_TOKEN: "", STELLARR_WEBHOOK_URL: " " });
  assert.equal(settings.secrets.bot?.reveal(), "s3cr3t-credential");
  assert.equal(settings.secrets.github, null);
  assert.equal(settings.secrets.webhook, null);
  assert.equal(JSON.stringify(settings).includes("s3cr3t"), false);

  assert.match(faultsOf(() => loadSettings({ ...base, STELLARR_URL: "", STELLARR_BOT_TOKEN: "token" })).join(), /STELLARR_URL: needed/);
  assert.match(faultsOf(() => loadSettings({ ...base, GITHUB_TOKEN_FILE: join(path, "empty") })).join(), /is empty/);
  assert.match(faultsOf(() => loadSettings({ ...base, GITHUB_TOKEN_FILE: join(path, "none") })).join(), /ENOENT/);
  assert.match(faultsOf(() => loadSettings({ ...base, GITHUB_TOKEN: "a", GITHUB_TOKEN_FILE: join(path, "credential") })).join(), /not both/);
});

test("the way of delivery and the credentials have to fit", async t => {
  const path = await folder(t, {
    "bot.json": '{"repositories":[{"name":"example/repo"}]}', "webhook.json": '{"repositories":[{"name":"example/repo"}],"delivery":"webhook"}'
  });
  const bot = { STELLARR_URL: "https://chat.example.com", STELLARR_BOT_TOKEN: "token" };
  const hook = { STELLARR_WEBHOOK_URL: webhook };
  const faults = (name, env) => faultsOf(() => loadSettings({ CONFIG_FILE: join(path, name), ...env }));
  assert.deepEqual(faults("bot.json", bot), []);
  assert.match(faults("bot.json", {}).join(), /^STELLARR_BOT_TOKEN: the bot needs its credential to post/);
  const unreadable = join(path, "none");
  assert.match(faults("bot.json", { STELLARR_BOT_TOKEN_FILE: unreadable }).join("\n"), /^STELLARR_BOT_TOKEN_FILE: .*ENOENT.*$/);
  assert.match(faults("webhook.json", { STELLARR_WEBHOOK_URL_FILE: unreadable }).join("\n"), /^STELLARR_WEBHOOK_URL_FILE: .*ENOENT.*$/);
  assert.match(faults("bot.json", { ...bot, ...hook }).join(), /^STELLARR_WEBHOOK_URL: used only with/);
  for (const env of [bot, hook, { ...bot, ...hook }]) assert.deepEqual(faults("webhook.json", env), []);
  assert.match(faults("webhook.json", {}).join(), /^Nothing to run/);
  assert.deepEqual(loadSettings({ CONFIG_FILE: join(path, "bot.json") }, { printing: true }).secrets, { github: null, webhook: null, bot: null });
});

test("an address without encryption is taken on the own network only, and only when that is allowed", () => {
  const instance = (address, allowPlaintext = true) => instanceFault(address, { allowPlaintext }) === null;
  const hook = address => !("fault" in webhookAddress(`${address}/api/webhooks/1/secret`, { allowPlaintext: true }));
  assert.ok(instance("https://chat.example.com", false) && instance("https://chat.example.com:8443/", false));
  assert.ok(!instance("http://stellarr", false));
  for (const own of ["http://stellarr", "http://127.0.0.1:8080", "http://10.1.2.3", "http://172.31.0.1", "http://[::1]", "http://[fd00::1]"])
    assert.ok(instance(own) && hook(own), own);
  for (const foreign of ["http://chat.example.com", "http://10.example.com", "http://172.32.0.1", "http://203.0.113.7", "http://[2001:db8::1]"])
    assert.ok(!instance(foreign) && !hook(foreign), foreign);
  for (const wrong of ["chat.example.com", "https://chat.example.com/app", "https://chat.example.com/?a", "https://me@chat.example.com", "ftp://chat.example.com"])
    assert.ok(!instance(wrong), wrong);
});

test("no message about a fault repeats a secret", async t => {
  const path = await folder(t, { "config.json": `{"repositories": [], "token": "ghp_secret", ${webhook}` });
  const faults = [
    ...faultsOf(() => loadSettings({ CONFIG_FILE: join(path, "config.json"), STELLARR_WEBHOOK_URL: webhook.replace("https", "http") })),
    ...faultsOf(() => loadSettings({ CONFIG_FILE: join(path, "config.json"), STELLARR_WEBHOOK_URL: `${webhook}?wait=true`, GITHUB_TOKEN: "ghp secret" })),
    ...faultsOf(() => loadSettings({ CONFIG_FILE: join(path, "config.json"), STELLARR_WEBHOOK_URL: "s3cr3t" }))
  ].join("\n");
  assert.match(faults, /this is not valid JSON/);
  assert.match(faults, /https:\/\/\./);
  assert.doesNotMatch(faults, /s3cr3t|ghp/);
});

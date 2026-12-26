// The whole bot between a fake provider and the Stellarr instance that comes with the SDK.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTestInstance } from "@stellarr/sdk/bots/testing";
import { startApp } from "../../src/app.js";
import { parseConfig } from "../../src/config.js";
import { createLog } from "../../src/log.js";
import { redactor, Secret } from "../../src/secret.js";
import { FakeProvider, geminiAnswer } from "./fake-provider.js";
import assert from "node:assert/strict";

export const manifestText = await readFile(new URL("../../stellarr.bot.json", import.meta.url), "utf8");
export const apiKey = "test-key-3fQ9zLm2XwT7";

export async function until(check, what) {
  for (let i = 0; i < 800; i++) {
    const found = await check();
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail(`waited in vain for ${what}`);
}

/** @param {import("node:test").TestContext} t @param {object} [options] */
export async function world(t, { config = {}, manifest = manifestText, channels = 1, wrongCredential = false, answer = () => geminiAnswer("Hello!") } = {}) {
  const provider = await FakeProvider.start(t, answer);
  const instance = await startTestInstance({ manifest: JSON.parse(manifest), channels });
  const folder = await mkdtemp(join(tmpdir(), "llm-bot-"));
  const secrets = { credential: new Secret(wrongCredential ? "a-wrong-credential" : instance.connection.token), keys: { GEMINI_API_KEY: new Secret(apiKey) } };
  const lines = [];
  const log = createLog({ redact: redactor([secrets.credential, secrets.keys.GEMINI_API_KEY]), write: line => { lines.push(line); } });
  const start = () => startApp({
    config: parseConfig({ models: [{ name: "gemini", provider: "gemini", model: "gemini-helium", baseUrl: provider.url }], ...config }),
    ...secrets, instance: instance.connection.instance, allowPlaintext: true, dataDir: folder, healthPort: 0, manifest
  }, { log });
  const running = await start();
  const made = { provider, instance, folder, lines, running, log: () => lines.join(""), start, state: () => readFile(join(folder, "state.json"), "utf8") };
  t.after(async () => {
    await made.running.stop();
    await instance.close();
    await rm(folder, { recursive: true, force: true });
  });
  return made;
}

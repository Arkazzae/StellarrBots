// The first bot in the README of the repository, run as it is written there.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startTestInstance } from "@stellarr/sdk/bots/testing";

const readme = new URL("../../README.md", import.meta.url);

test("the bot in the README answers its command and posts once a day", { skip: !existsSync(readme) }, async t => {
  const section = (await readFile(readme, "utf8")).split("\n## ").find(part => part.startsWith("Write your own bot")) ?? "";
  const block = language => new RegExp(`\`\`\`${language}\\n([^]*?)\`\`\``).exec(section)?.[1] ?? assert.fail(`no ${language} block`);
  const folder = await mkdtemp(join(tmpdir(), "readme-bot-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, "stellarr.bot.json"), block("json"));
  await writeFile(join(folder, "bot.mjs"), block("js"));
  await symlink(fileURLToPath(new URL("../node_modules", import.meta.url)), join(folder, "node_modules"));

  const instance = await startTestInstance({ manifest: JSON.parse(block("json")) });
  t.after(() => instance.close());
  const env = { PATH: process.env.PATH, STELLARR_URL: instance.connection.instance, STELLARR_BOT_TOKEN: instance.connection.token, ALLOW_PLAINTEXT: "true" };

  for (const start of ["the first start", "a restart"]) {
    const bot = spawn(process.execPath, ["bot.mjs"], { cwd: folder, env, stdio: ["ignore", "inherit", "inherit"] });
    t.after(() => bot.kill("SIGKILL"));
    const ended = new Promise(resolve => bot.on("close", resolve));
    const { text } = await instance.invoke("question");
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(instance.messages.map(message => message.text), [`**Question of the day:** ${text}`], start);
    assert.match(instance.messages[0].key, /^question-\d{4}-\d\d-\d\d$/);
    bot.kill("SIGTERM");
    assert.equal(await ended, 0, start);
  }
});

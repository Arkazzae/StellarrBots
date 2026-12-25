// One question from the terminal, without Stellarr: the same way through the bot, with the answer printed.
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { Answerer, declineText } from "./answerer.js";
import { modelsOf } from "./app.js";
import { ConfigError } from "./config.js";
import { messageUnits } from "./commands.js";
import { sniff } from "./files.js";
import { split } from "./formatting.js";
import { Health } from "./health.js";
import { Limits } from "./limits.js";
import { Line } from "./line.js";
import { Store } from "./store.js";

/** What a browser would say about the files that cannot be told apart by their first bytes. @type {Record<string, string>} */
const types = { ".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg", ".m4a": "audio/mp4", ".weba": "audio/webm", ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime" };

/** @param {string} path */
async function attachmentOf(path) {
  const { size } = await stat(path).catch(() => { throw new ConfigError([`The file ${path} cannot be read.`]); });
  const type = types[extname(path).toLowerCase()] ?? sniff(await readFile(path), "")?.type ?? "";
  return { id: path, name: basename(path), type, size };
}

/**
 * @param {import("./config.js").Settings} settings
 * @param {{ question: string, model?: string, files: string[], log: import("./log.js").Log }} options
 */
export async function rehearse(settings, { question, model, files, log }) {
  const { config } = settings;
  const { id, name } = JSON.parse(settings.manifest);
  const attachments = await Promise.all(files.map(attachmentOf));
  const answerer = new Answerer({
    models: modelsOf(settings, log), config, bot: { id, name },
    limits: new Limits(config, { store: Store.inMemory() }), line: new Line(config.limits), health: new Health(), log
  });
  try {
    const answer = await answerer.answer({
      installationId: "", channelId: "", actorId: "", model, signal: new AbortController().signal,
      conversation: async () => ({
        entries: [{ id: "now", kind: "member", name: "Tester", handle: null, text: question, at: Date.now(), attachments }], earlier: false, source: "trial",
        read: async file => ({ bytes: await readFile(file.id), type: file.type })
      })
    });
    // Where one message ends and the next begins is worth seeing too.
    return { text: split(answer, messageUnits).join("\n\n---------- next message ----------\n\n"), declined: false };
  } catch (error) {
    return { text: `(declined) ${declineText(error, log)}`, declined: true };
  }
}

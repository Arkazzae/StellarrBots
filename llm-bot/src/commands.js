// /ask and /ask-reset. A command has to be answered within its window, 15 seconds unless the bot may read the channel,
// and a model may need longer. Then the command gets one short line, and the answer follows as a message.
import { decline, escapeText } from "@stellarr/sdk/bots";
import { Declined } from "./declined.js";
import { readChannel } from "./history.js";
import { messageUnits } from "./outlet.js";
import { clean, shorten } from "./text.js";
import { second, within } from "./time.js";

/** What is left of the window for the way back to Stellarr. */
const reserve = 2.5 * second;

/**
 * @typedef {import("@stellarr/sdk/bots").CommandContext & Partial<import("./history.js").Reader>} Context
 *
 * @typedef {object} Parts What the handlers need.
 * @property {import("./answerer.js").Answerer} answerer
 * @property {import("./memory.js").Memory} memory
 * @property {import("./outlet.js").Outlet} outlet
 * @property {import("./config.js").Config} config
 * @property {import("./jobs.js").Jobs} jobs
 * @property {import("./log.js").Log} log
 */

/** @param {Parts} parts @returns {Record<string, import("@stellarr/sdk/bots").CommandHandler>} */
export function createCommands({ answerer, memory, outlet, config, jobs, log }) {
  const { texts } = config;

  /** @param {Context} context */
  async function ask(context) {
    const { installationId, channelId, actorId, args, ttlMs } = context;
    const place = `${installationId}:${channelId}`;
    const question = String(args.question ?? "");
    // Stellarr shows who used the command but not with what, so the answer begins with the question.
    const title = shorten(clean(question), 200);
    const head = title === "" ? "" : `**${escapeText(title)}**\n`;

    const work = new AbortController();
    const answering = answerer.answer({
      installationId, channelId, actorId, signal: AbortSignal.any([work.signal, jobs.signal]),
      model: args.model === undefined ? undefined : String(args.model),
      conversation: async () =>
        await readChannel(context, { config, since: memory.since(place), log, asked: { actor: actorId, question, now: Date.now() } })
          ?? { entries: memory.entries(place, { actor: actorId, question }), earlier: false, source: "memory" },
      remember: async (answer, source) => { if (source === "memory") await memory.remember(place, { actor: actorId, question, answer }); }
    }).then(text => ({ text: head + text }), error => ({ declined: answerer.declineText(error) }));

    const result = await within(answering, Math.max(ttlMs - reserve, second));
    if (result !== null) return "text" in result ? outlet.reply(context, result.text, messageUnits) : decline(result.declined);
    if (!outlet.open(context)) {
      work.abort(new Declined(texts.noLater));
      return decline(texts.noLater);
    }
    // The command has its answer then, so what would have been a decline goes to the channel too.
    outlet.later(context, answering.then(late => ("text" in late ? late.text : head + late.declined)));
    return head + texts.later;
  }

  return {
    ask,
    async "ask-reset"({ installationId, channelId }) {
      try { await memory.forget(`${installationId}:${channelId}`); }
      catch (error) { return decline(answerer.declineText(error)); }
      return texts.reset;
    }
  };
}

// /ask and /ask-reset. A command has to be answered within its window, 15 seconds on Stellarr 0.8.0, and a model may need
// longer. Then the command gets one short line, and the answer follows as a message of the bot's own.
import { decline, escapeText } from "@stellarr/sdk/bots";
import { declineText } from "./answerer.js";
import { Declined } from "./declined.js";
import { split } from "./formatting.js";
import { channel } from "./history.js";
import { clean, shorten } from "./text.js";
import { second, sleep, within } from "./time.js";

/** The most characters of an answer to a command and of a message of the bot's own. */
export const messageUnits = 2000;

/** What is left of the window for the way back to Stellarr. */
const reserve = 2.5 * second;

/** The reply and the messages after it travel separately. This keeps them in order. */
const headStart = second / 2;

const cannotWait = "The model needed longer than a command may take. Later answers need this channel under “Channels for messages of its own”, which the server's owner chooses.";
const cutShort = "\n*(There is more, but I may post only one message in this channel.)*";

/**
 * @typedef {import("@stellarr/sdk/bots").CommandContext & Partial<import("./history.js").Reader>} Context
 *
 * @param {object} options
 * @param {import("./answerer.js").Answerer} options.answerer
 * @param {import("./memory.js").Memory} options.memory
 * @param {import("./outlet.js").Outlet} options.outlet
 * @param {import("./config.js").Config} options.config
 * @param {import("./jobs.js").Jobs} options.jobs
 * @param {import("./log.js").Log} options.log
 * @returns {Record<string, import("@stellarr/sdk/bots").CommandHandler>}
 */
export function createCommands({ answerer, memory, outlet, config, jobs, log }) {
  /** @param {Context} context */
  async function ask(context) {
    const { interactionId, installationId, channelId, actorId, args, ttlMs } = context;
    const place = `${installationId}:${channelId}`;
    const question = String(args.question ?? "");
    // Stellarr shows who used the command but not with what, so the answer begins with the question.
    const title = shorten(clean(question), 200);
    const head = title === "" ? "" : `**${escapeText(title)}**\n`;

    const work = new AbortController();
    const reader = /** @type {import("./history.js").Reader | null} */ (typeof context.history === "function" ? context : null);
    const answering = answerer.answer({
      installationId, channelId, actorId, signal: AbortSignal.any([work.signal, jobs.signal]),
      model: args.model === undefined ? undefined : String(args.model),
      conversation: async () => (reader
        ? channel(reader, { messages: config.history.messages, since: memory.since(place), asked: { actor: actorId, question, now: Date.now() } })
        : { entries: memory.entries(place, { actor: actorId, question }), earlier: false, source: "memory" }),
      remember: async answer => { if (!reader) await memory.remember(place, { actor: actorId, question, answer }); }
    }).then(text => ({ text: head + text }), error => ({ declined: declineText(error, log) }));

    const result = await within(answering, Math.max(ttlMs - reserve, second));
    if (result === null) {
      if (!outlet.open(context)) {
        work.abort(new Declined(cannotWait));
        return decline(cannotWait);
      }
      jobs.add(answering.then(late => outlet.post(context, interactionId, split("text" in late ? late.text : `${head}${late.declined}`, messageUnits))));
      return `${head}This takes a little longer. The answer follows here.`;
    }
    if ("declined" in result) return decline(result.declined);

    const [first, ...others] = split(result.text, messageUnits);
    if (others.length === 0) return first;
    if (!outlet.open(context)) return split(result.text, messageUnits - cutShort.length)[0] + cutShort;
    jobs.add(sleep(headStart).then(() => outlet.post(context, interactionId, others)));
    return first;
  }

  return {
    ask,
    async "ask-reset"({ installationId, channelId }) {
      try { await memory.forget(`${installationId}:${channelId}`); }
      catch (error) { return decline(declineText(error, log)); }
      return "Forgotten. I start afresh in this channel.";
    }
  };
}

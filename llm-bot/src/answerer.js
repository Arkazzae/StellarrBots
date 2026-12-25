// One question to one answer: whether it may be asked, when it is its turn, what the model gets to see, and what its
// answer or its fault becomes. Where the question came from and how the answer gets back is up to the caller.
import { Declined } from "./declined.js";
import { load } from "./files.js";
import { split, toStellarr } from "./formatting.js";
import { reason } from "./log.js";
import { systemText } from "./prompt.js";
import { ProviderError } from "./providers/provider.js";
import { second } from "./time.js";
import { attachmentsOf, fit, turnsOf } from "./transcript.js";

/**
 * @typedef {object} Conversation
 * @property {import("./transcript.js").Entry[]} entries Oldest first, the question last.
 * @property {boolean} earlier Whether there are older messages than these.
 * @property {"history" | "memory" | "trial"} source
 * @property {import("./files.js").Read} [read] Fetches an attachment.
 *
 * @typedef {object} Question
 * @property {string} installationId
 * @property {string} channelId
 * @property {string} actorId
 * @property {string} [model] The name somebody asked for.
 * @property {AbortSignal} signal
 * @property {(signal: AbortSignal) => Promise<Conversation>} conversation Read when it is the question's turn.
 * @property {(answer: string) => Promise<void>} [remember] Called with the answer before the next question's turn.
 */

/** What a member reads when the model gives no answer. @type {Record<import("./providers/provider.js").FaultKind, string>} */
const words = {
  key: "I am not allowed to use this model. Whoever runs me has to look at it.",
  model: "The provider does not know this model. Whoever runs me has to look at it.",
  paid: "The account for this model has no money left or reached its limit. Whoever runs me has to look at it.",
  quota: "The provider's allowance for this model is used up for today.",
  busy: "The model has too much to do right now. Try again in a minute.",
  long: "This is more than the model can read at once. Try a shorter question, or /ask-reset.",
  refused: "The model does not answer this.",
  request: "The model could not take this question. Whoever runs me finds the reason in my log.",
  network: "I cannot reach the model right now. Try again in a minute.",
  empty: "The model gave no answer. Try again, or ask in another way."
};

/** The faults that only a person can end. */
const troubles = /** @type {Partial<Record<import("./providers/provider.js").FaultKind, string>>} */ ({
  key: "the provider refuses the key", model: "the provider does not know this model", paid: "the provider wants money or has reached a limit of the account"
});

/** The time in front of a message is for the model to read. Now and then one writes it too. */
const imitated = /^\[\d\d:\d\d(?:, edited)?\] (?:[^\n:]{1,90}: )?/;

export class Answerer {
  /**
   * @param {object} options
   * @param {import("./providers/index.js").Model[]} options.models
   * @param {import("./config.js").Config} options.config
   * @param {{ id: string, name: string }} options.bot
   * @param {import("./limits.js").Limits} options.limits
   * @param {import("./line.js").Line} options.line
   * @param {import("./health.js").Health} options.health
   * @param {import("./log.js").Log} options.log
   * @param {() => number} [options.now]
   */
  constructor({ models, config, bot, limits, line, health, log, now = Date.now }) {
    this.models = models;
    this.config = config;
    this.bot = bot;
    this.limits = limits;
    this.line = line;
    this.health = health;
    this.log = log;
    this.now = now;
  }

  /** @param {string} channelId @param {string} [wanted] */
  #pick(channelId, wanted) {
    const name = wanted ?? this.config.channels.get(channelId) ?? this.models[0].name;
    const model = this.models.find(known => known.name.toLowerCase() === name.trim().toLowerCase());
    if (model) return model;
    throw new Declined(`I do not know this model. I have: ${this.models.map(known => known.name).join(", ")}`.slice(0, 200));
  }

  /**
   * Resolves with the answer as Stellarr formats it, of any length. Rejects with `Declined`, or with the reason of the
   * signal.
   * @param {Question} question
   */
  async answer({ installationId, channelId, actorId, model: wanted, signal, conversation, remember }) {
    const model = this.#pick(channelId, wanted);
    await this.limits.take(`${installationId}:${actorId}`);
    const time = this.config.answerSeconds * second;
    const until = Date.now() + time;
    const tooLate = AbortSignal.timeout(time);
    const either = AbortSignal.any([signal, tooLate]);
    try {
      return await this.line.run(`${installationId}:${channelId}`, either, async () => {
        const answer = this.#shorten(await this.#ask(model, await conversation(either), { signal: either, until }));
        await remember?.(answer);
        return answer;
      });
    } catch (error) {
      if (tooLate.aborted && !signal.aborted) {
        this.log.warn(`${model.name}: no answer within ${this.config.answerSeconds} s`);
        throw new Declined("The model did not answer in time. Try again, or ask for something shorter.");
      }
      throw error;
    }
  }

  /**
   * @param {import("./providers/index.js").Model} model
   * @param {Conversation} conversation
   * @param {{ signal: AbortSignal, until: number }} options
   */
  async #ask(model, conversation, options) {
    const { characters } = this.config.history;
    try {
      const answer = await this.#attempt(model, conversation, characters, options).catch(error => {
        // The model reads less than the configuration says. Better an answer from the last few messages than none.
        if (!(error instanceof ProviderError) || error.kind !== "long" || conversation.entries.length < 2) throw error;
        this.log.warn(`${model.name}: the conversation was too long, next attempt with a quarter of it. Lower history.characters`);
        return this.#attempt(model, conversation, characters / 4, options);
      });
      this.health.fine(`model:${model.name}`);
      const text = toStellarr(answer.text.trim().replace(imitated, ""));
      if (text === "") throw new Declined(words.empty);
      return answer.stop === "length" ? `${text}…\n*(The answer was longer than I may write.)*` : text;
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      const trouble = troubles[error.kind];
      if (trouble) this.health.trouble(`model:${model.name}`, `${model.name}: ${trouble}`);
      this.log[error.kind === "refused" ? "info" : trouble || error.kind === "request" ? "error" : "warn"](`${model.name} (${model.target.model})`, error);
      throw new Declined(words[error.kind]);
    }
  }

  /**
   * @param {import("./providers/index.js").Model} model
   * @param {Conversation} conversation
   * @param {number} characters
   * @param {{ signal: AbortSignal, until: number }} options
   */
  async #attempt(model, { entries, earlier, source, read }, characters, options) {
    const { config, bot } = this;
    const kept = fit(entries, characters);
    const attachments = read ? attachmentsOf(kept) : [];
    const shown = !read || attachments.length === 0 ? new Map() : await load(attachments, {
      read, accepts: await model.accepts(options.signal), most: config.history.attachments, characters: Math.floor(characters / 2),
      signal: options.signal, log: this.log
    });
    const answer = await model.ask({
      system: systemText({ bot, source, operator: config.system }),
      turns: turnsOf(kept, { timeZone: config.timeZone, now: this.now(), earlier: earlier || kept.length < entries.length, shown })
    }, options).catch(async error => {
      if (error instanceof ProviderError && error.spent > 0) await this.limits.spend(error.spent);
      throw error;
    });
    await this.limits.spend(answer.inputTokens + answer.outputTokens);
    this.log.info(`${model.name}: ${answer.inputTokens} tokens in, ${answer.outputTokens} out`);
    return answer;
  }

  /** @param {string} text */
  #shorten(text) {
    const most = this.config.limits.answerCharacters;
    if (text.length <= most) return text;
    return `${split(text, most)[0]}\n*(The answer went on. This is as much as I may write.)*`;
  }
}

/** The words for a member, whatever went wrong. What is not a decline is the bot's own fault. @param {unknown} error @param {import("./log.js").Log} log */
export function declineText(error, log) {
  if (error instanceof Declined) return error.message;
  log.error("Unexpected error", error instanceof Error ? error.stack ?? reason(error) : error);
  return "Something went wrong here. Whoever runs me finds the reason in my log.";
}

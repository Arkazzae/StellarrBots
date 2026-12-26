// One question to one answer: whether it may be asked, when it is its turn, what the model gets to see, and what its
// answer or its fault becomes. Where the question came from and how the answer gets back is up to the caller.
import { Declined } from "./declined.js";
import { load } from "./files.js";
import { split, toStellarr } from "./formatting.js";
import { reason } from "./log.js";
import { systemText } from "./prompt.js";
import { ProviderError } from "./providers/provider.js";
import { fill } from "./texts.js";
import { second } from "./time.js";
import { attachmentsOf, fit, turnsOf } from "./transcript.js";

/**
 * @typedef {object} Conversation
 * @property {import("./transcript.js").Entry[]} entries Oldest first, the question last.
 * @property {boolean} earlier Whether there are older messages than these.
 * @property {"history" | "memory" | "trial" | "direct"} source
 * @property {{ channel: string, server: string }} [place]
 * @property {import("./files.js").Read} [read] Fetches an attachment.
 *
 * @typedef {object} Question
 * @property {string} installationId
 * @property {string} channelId
 * @property {string} actorId
 * @property {string} [model] The name somebody asked for.
 * @property {AbortSignal} signal
 * @property {(signal: AbortSignal) => Promise<Conversation>} conversation Read when it is the question's turn.
 * @property {(answer: string, source: Conversation["source"]) => Promise<void>} [remember] Called before the next question's turn.
 */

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
    throw new Declined(fill(this.config.texts.unknownModel, { models: this.models.map(known => known.name).join(", ") }));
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
        const found = await conversation(either);
        const answer = this.#shorten(await this.#ask(model, found, { signal: either, until }));
        await remember?.(answer, found.source);
        return answer;
      });
    } catch (error) {
      if (tooLate.aborted && !signal.aborted) {
        this.log.warn(`${model.name}: no answer within ${this.config.answerSeconds} s`);
        throw new Declined(this.config.texts.tooSlow);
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
      if (text === "") throw new Declined(this.config.texts.empty);
      return answer.stop === "length" ? `${text}…\n*${this.config.texts.cutOff}*` : text;
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      const trouble = troubles[error.kind];
      if (trouble) this.health.trouble(`model:${model.name}`, `${model.name}: ${trouble}`);
      this.log[error.kind === "refused" ? "info" : trouble || error.kind === "request" ? "error" : "warn"](`${model.name} (${model.target.model})`, error);
      throw new Declined(this.config.texts[error.kind]);
    }
  }

  /**
   * @param {import("./providers/index.js").Model} model
   * @param {Conversation} conversation
   * @param {number} characters
   * @param {{ signal: AbortSignal, until: number }} options
   */
  async #attempt(model, { entries, earlier, source, place, read }, characters, options) {
    const { config, bot } = this;
    const kept = fit(entries, characters);
    const attachments = read ? attachmentsOf(kept) : [];
    const shown = !read || attachments.length === 0 ? new Map() : await load(attachments, {
      read, accepts: await model.accepts(options.signal), most: config.history.attachments, characters: Math.floor(characters / 2),
      signal: options.signal, log: this.log
    });
    const answer = await model.ask({
      system: systemText({ bot, source, place, operator: config.system }),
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
    return `${split(text, most)[0]}\n*${this.config.texts.tooLong}*`;
  }

  /** The words for a member, whatever went wrong. What is not a decline is the bot's own fault. @param {unknown} error */
  declineText(error) {
    if (error instanceof Declined) return error.message;
    this.log.error("Unexpected error", error instanceof Error ? error.stack ?? reason(error) : error);
    return this.config.texts.broken;
  }
}

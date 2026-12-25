// The providers by the name they have in the configuration, and a model that keeps trying while it makes sense.
import { reason } from "../log.js";
import { second, sleepUnless } from "../time.js";
import { anthropic } from "./anthropic.js";
import { compatible } from "./compatible.js";
import { gemini } from "./gemini.js";
import { ollama } from "./ollama.js";
import { openai } from "./openai.js";
import { ask, ProviderError } from "./provider.js";

/** @typedef {"gemini" | "anthropic" | "openai" | "ollama" | "compatible"} ProviderName */

/** @type {Record<ProviderName, import("./provider.js").Provider>} */
export const providers = { gemini, anthropic, openai, ollama, compatible };

/** The pauses before the second and the third attempt, when the provider names none. */
const pauses = [second, 4 * second];

/** Another attempt needs at least this long to be of use. */
const shortest = 3 * second;

export class Model {
  /** @type {Promise<import("./provider.js").Accepts> | null} */
  #accepts = null;

  /**
   * @param {import("../config.js").ModelConfig} config
   * @param {{ key: import("../secret.js").Secret | null, log: import("../log.js").Log }} options
   */
  constructor(config, { key, log }) {
    this.name = config.name;
    this.config = config;
    this.provider = providers[config.provider];
    this.target = { ...config, key };
    this.log = log;
  }

  /** The files this model takes. @param {AbortSignal} signal */
  accepts(signal) {
    this.#accepts ??= this.#findAccepts(signal).catch(error => {
      // Asked again with the next question.
      this.#accepts = null;
      throw error;
    });
    return this.#accepts;
  }

  /** @param {AbortSignal} signal */
  async #findAccepts(signal) {
    const { provider, config } = this;
    const kinds = config.accepts ?? await provider.ask?.(this.target, signal) ?? provider.usual;
    return Object.fromEntries(Object.entries(provider.accepts).filter(([kind]) => kinds.includes(/** @type {any} */ (kind))));
  }

  /**
   * @param {import("./provider.js").Question} question
   * @param {{ signal: AbortSignal, until: number }} options `until`: when an answer is of no use any more.
   */
  async ask(question, { signal, until }) {
    for (let attempt = 0; ; attempt++) {
      try { return await ask(this.provider, this.target, question, signal); }
      catch (error) {
        if (!(error instanceof ProviderError) || !error.retry || attempt >= pauses.length) throw error;
        // A little chance in it, so that several bots do not come back at the same moment.
        const pause = error.afterMs ?? pauses[attempt] * (1 + Math.random() / 2);
        if (Date.now() + pause + shortest > until) throw error;
        this.log.info(`${this.name}: next attempt in ${Math.ceil(pause / second)} s, ${reason(error)}`);
        await sleepUnless(pause, signal);
      }
    }
  }
}

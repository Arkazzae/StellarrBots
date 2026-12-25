// What still goes on after a command was answered. A stop waits for it.
import { reason } from "./log.js";

export class Jobs {
  /** @type {Set<Promise<void>>} */
  #running = new Set();
  #stopping = new AbortController();

  /** @param {{ log: import("./log.js").Log }} options */
  constructor({ log }) { this.log = log; }

  /** Aborts when the bot stops, with what the people who wait for an answer are told. */
  get signal() { return this.#stopping.signal; }

  /** @param {Promise<void>} work */
  add(work) {
    const done = work.catch(error => this.log.error("Unexpected error", error instanceof Error ? error.stack ?? reason(error) : error))
      .finally(() => { this.#running.delete(done); });
    this.#running.add(done);
  }

  /** Ends the questions in progress and resolves when everybody who waits was told. @param {Error} why */
  async stop(why) {
    this.#stopping.abort(why);
    await Promise.all(this.#running);
  }
}

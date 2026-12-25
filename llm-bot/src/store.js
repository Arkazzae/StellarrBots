// What the bot must remember over a restart, in one file that is always whole.
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { reason } from "./log.js";

/**
 * @typedef {object} Exchange A question asked with /ask and its answer, kept only where the bot cannot read the channel.
 * @property {number} at
 * @property {string} actor Stellarr's own identifier for a member, which says nothing about the account.
 * @property {string} question
 * @property {string} answer
 *
 * @typedef {object} ChannelMemory
 * @property {number} since What is older was forgotten with /ask-reset.
 * @property {Exchange[]} exchanges
 *
 * @typedef {object} State
 * @property {1} version
 * @property {Record<string, ChannelMemory>} channels Under "<installation>:<channel>".
 * @property {{ day: string, requests: number, tokens: number, members: Record<string, number> }} usage Of the current day.
 */

const version = 1;

/** @returns {State} */
const empty = () => ({ version, channels: {}, usage: { day: "", requests: 0, tokens: 0, members: {} } });

export class Store {
  /** @type {Promise<unknown>} */
  #last = Promise.resolve();

  /**
   * @param {State} state
   * @param {string | null} folder Null keeps everything in memory.
   * @param {import("./health.js").Health} [health]
   */
  constructor(state, folder, health) {
    this.state = state;
    this.folder = folder;
    this.health = health;
  }

  static inMemory() { return new Store(empty(), null); }

  /**
   * @param {string} folder
   * @param {{ log: import("./log.js").Log, health?: import("./health.js").Health }} options
   */
  static async open(folder, { log, health }) {
    await mkdir(folder, { recursive: true });
    const path = join(folder, "state.json");
    let text = null;
    try { text = await readFile(path, "utf8"); }
    catch (error) { if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") throw error; }
    let state = empty();
    if (text !== null) {
      let found = null;
      try { found = JSON.parse(text); } catch { /* handled below */ }
      if (found?.version > version) throw new Error(`${path} was written by a newer version of the bot`);
      if (found?.version === version) state = { ...state, ...found };
      else {
        await rename(path, `${path}.damaged`);
        log.error("The state file cannot be read. It is now beside the new one as state.json.damaged, and the bot starts afresh");
      }
    }
    const store = new Store(state, folder, health);
    // Says at the start, not at the first question, that the folder cannot be written.
    await store.update(() => {});
    return store;
  }

  /**
   * Changes a copy of the state, writes it and only then makes it current. Changes wait for one another.
   * @param {(draft: State) => void} change
   */
  update(change) {
    const run = this.#last.then(async () => {
      const draft = structuredClone(this.state);
      change(draft);
      if (this.folder !== null) await this.#write(JSON.stringify(draft));
      this.state = draft;
    });
    this.#last = run.catch(() => {});
    return run;
  }

  /** @param {string} text */
  async #write(text) {
    try {
      await this.#replace(text);
      this.health?.fine("state");
    } catch (error) {
      this.health?.trouble("state", `the state cannot be written to ${this.folder}: ${reason(error)}`);
      throw error;
    }
  }

  /** A new file first, on the disk for good, and then one rename: a power cut leaves the old file or the new one. @param {string} text */
  async #replace(text) {
    const folder = /** @type {string} */ (this.folder);
    const path = join(folder, "state.json");
    const file = await open(`${path}.new`, "w", 0o600);
    try {
      await file.writeFile(text);
      await file.sync();
    } finally { await file.close(); }
    await rename(`${path}.new`, path);
    const directory = await open(folder, "r");
    // Not every file system lets a folder be synced; the rename stands without it.
    try { await directory.sync(); } catch { /* see above */ } finally { await directory.close(); }
  }
}

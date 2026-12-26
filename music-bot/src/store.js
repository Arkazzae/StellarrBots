// Everything the bot must remember over a restart, in one file that is always whole.
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { reason } from "./log.js";

/**
 * @typedef {object} State
 * @property {1} version
 * @property {Record<string, import("./player.js").Saved>} servers By the bot's installation on the server.
 */

const version = 1;

/** A queue that nobody has asked for in this time is forgotten, and with it who asked for what. */
const keptFor = 30 * 24 * 60 * 60 * 1000;

export class Store {
  /** @type {Promise<unknown>} */
  #last = Promise.resolve();
  #written = "";

  /** @param {State} state @param {string} folder @param {import("./health.js").Health} [health] */
  constructor(state, folder, health) {
    this.state = state;
    this.folder = folder;
    this.health = health;
  }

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
    /** @type {State} */
    let state = { version, servers: {} };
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
    for (const [id, { at }] of Object.entries(state.servers)) if (Date.now() - at > keptFor) delete state.servers[id];
    const store = new Store(state, folder, health);
    // Says at the start, not at the first track, that the folder cannot be written.
    await store.save();
    return store;
  }

  /** What to keep for one server, or null for nothing. @param {string} id @param {import("./player.js").Saved | null} saved */
  keep(id, saved) {
    if (saved) this.state.servers[id] = saved;
    else delete this.state.servers[id];
    this.save().catch(() => { /* the health check says it */ });
  }

  /** Writes the state. Writes wait for one another, and one that has nothing new is left out. */
  save() {
    const run = this.#last.then(async () => {
      const text = JSON.stringify(this.state);
      if (text === this.#written) return;
      try {
        await this.#replace(text);
        this.#written = text;
        this.health?.fine("state");
      } catch (error) {
        this.health?.trouble("state", `the state cannot be written to ${this.folder}: ${reason(error)}`);
        throw error;
      }
    });
    this.#last = run.catch(() => {});
    return run;
  }

  /** A new file first, on the disk for good, and then one rename: a power cut leaves the old file or the new one. @param {string} text */
  async #replace(text) {
    const path = join(this.folder, "state.json");
    const file = await open(`${path}.new`, "w", 0o600);
    try {
      await file.writeFile(text);
      await file.sync();
    } finally { await file.close(); }
    await rename(`${path}.new`, path);
  }
}

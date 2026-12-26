// The operator's own music: a folder, searched by tags and file names.
import { readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative } from "node:path";
import { reason } from "../log.js";
import { describe } from "../sound/decode.js";
import { words } from "./match.js";

const endings = new Set([".aac", ".aif", ".aiff", ".flac", ".m4a", ".m4b", ".mka", ".mp3", ".oga", ".ogg", ".opus", ".wav", ".webm"]);

/** How many files are read at the same time. */
const readers = 4;

/**
 * @typedef {object} Entry What is known about a file. `stamp` changes when the file does.
 * @property {string} stamp
 * @property {string} title
 * @property {string | null} artist
 * @property {string | null} album
 * @property {number | null} seconds
 */

export class Library {
  /** Paths inside the folder. @type {Map<string, Entry>} */
  #entries = new Map();
  /** The words of each entry. @type {Map<string, { all: string, title: string }>} */
  #words = new Map();
  /** @type {NodeJS.Timeout | null} */
  #timer = null;
  #stopping = new AbortController();
  /** @type {Promise<void> | null} */
  #scan = null;

  /**
   * @param {{ folder: string, rescanMinutes: number, dataDir: string | null, log: import("../log.js").Log, health?: import("../health.js").Health }} options
   */
  constructor({ folder, rescanMinutes, dataDir, log, health }) {
    this.folder = folder;
    this.rescanMinutes = rescanMinutes;
    this.index = dataDir === null ? null : join(dataDir, "library.json");
    this.log = log;
    this.health = health;
  }

  /** Loads what is known from the last time and looks for changes in the background. */
  async start() {
    try {
      const known = this.index ? JSON.parse(await readFile(this.index, "utf8")) : {};
      if (known.folder === this.folder) for (const [path, entry] of Object.entries(known.entries)) this.#learn(path, /** @type {Entry} */ (entry));
    } catch { /* there is none yet, or it is damaged: it is made again */ }
    this.#timer = setInterval(() => this.scan(), this.rescanMinutes * 60_000);
    this.#timer.unref();
    this.scan();
  }

  stop() {
    if (this.#timer) clearInterval(this.#timer);
    this.#stopping.abort();
  }

  get size() { return this.#entries.size; }

  /** One look at the folder. Only new and changed files are read. */
  scan() {
    this.#scan ??= this.#look().then(() => this.health?.fine("library"), error => {
      if (this.#stopping.signal.aborted) return;
      this.health?.trouble("library", `the music folder ${this.folder} cannot be read: ${reason(error)}`);
      this.log.error(`The music folder ${this.folder} cannot be read`, error);
    }).finally(() => { this.#scan = null; });
    return this.#scan;
  }

  async #look() {
    // Links to other places are not followed, so what is outside the folder stays outside.
    const files = (await readdir(this.folder, { recursive: true, withFileTypes: true }))
      .filter(file => file.isFile() && endings.has(extname(file.name).toLowerCase()) && !file.name.startsWith("."))
      .map(file => relative(this.folder, join(file.parentPath, file.name))).sort();
    const present = new Set(files);
    for (const path of [...this.#entries.keys()]) if (!present.has(path)) { this.#entries.delete(path); this.#words.delete(path); }
    let changed = 0;
    let unread = 0;
    const waiting = files.values();
    await Promise.all(Array.from({ length: readers }, async () => {
      for (const path of waiting) {
        this.#stopping.signal.throwIfAborted();
        const { mtimeMs, size } = await stat(join(this.folder, path)).catch(() => ({ mtimeMs: 0, size: 0 }));
        const stamp = `${Math.round(mtimeMs)}-${size}`;
        if (this.#entries.get(path)?.stamp === stamp) continue;
        const usual = { title: basename(path, extname(path)), artist: null, album: null, seconds: null };
        try {
          const { title, artist, album, seconds } = await describe({ file: join(this.folder, path) }, { signal: this.#stopping.signal });
          this.#learn(path, { stamp, title: title ?? usual.title, artist, album, seconds });
          changed++;
        } catch {
          // Not a sound, whatever its name says, or a damaged one.
          this.#entries.delete(path);
          this.#words.delete(path);
          unread++;
        }
      }
    }));
    this.#stopping.signal.throwIfAborted();
    if (changed) await this.#save();
    if (changed || unread) this.log.info(`Library: ${this.size} tracks, ${changed} new or changed${unread ? `, ${unread} files cannot be read as sound` : ""}`);
  }

  /** @param {string} path @param {Entry} entry */
  #learn(path, entry) {
    this.#entries.set(path, entry);
    const title = words(entry.title).join(" ");
    const all = ` ${words([entry.title, entry.artist, entry.album, dirname(path), basename(path, extname(path))].filter(Boolean).join(" ")).join(" ")} `;
    this.#words.set(path, { all, title });
  }

  async #save() {
    if (!this.index) return;
    try {
      await writeFile(`${this.index}.new`, JSON.stringify({ folder: this.folder, entries: Object.fromEntries(this.#entries) }), { mode: 0o600 });
      await rename(`${this.index}.new`, this.index);
    } catch (error) { this.log.warn("The index of the library was not stored, so the next start reads the files again", error); }
  }

  /**
   * The tracks in which every word begins a word of the title, the artist, the album or the file's name.
   * @param {string} text
   * @returns {Promise<import("./index.js").Track[]>}
   */
  async search(text) {
    const wanted = words(text);
    if (wanted.length === 0) return [];
    const phrase = wanted.join(" ");
    const found = [];
    for (const [path, { all, title }] of this.#words) {
      if (!wanted.every(word => all.includes(` ${word}`))) continue;
      // The title itself, then a title that has the words, then the words anywhere. Of equals the shorter title.
      const rank = title === phrase ? 0 : ` ${title}`.includes(` ${phrase}`) ? 1 : 2;
      found.push({ path, rank, size: title.length });
    }
    return found.sort((a, b) => a.rank - b.rank || a.size - b.size || (a.path < b.path ? -1 : 1)).slice(0, 10).map(({ path }) => {
      const { title, artist, seconds } = /** @type {Entry} */ (this.#entries.get(path));
      return { source: "library", ref: path, title, artist, seconds };
    });
  }

  /** @param {import("./index.js").Track} track */
  async open({ ref }) {
    // The path comes from the state file, so it is taken only if the library knows it.
    if (!this.#entries.has(ref)) throw new Error(`${ref} is not in the library any more`);
    return { file: join(this.folder, ref) };
  }
}

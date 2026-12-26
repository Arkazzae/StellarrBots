// Links to YouTube, SoundCloud and Bandcamp, and a search by words, through yt-dlp: a program of its own that the
// operator installs and switches on. Nothing in this repository knows how to get a sound out of these sites. This file
// knows how to ask yt-dlp, which links to give it, and what it may cost.
import { copyFile, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { Program, ProgramError, run } from "../programs.js";
import { Refusal } from "../refusal.js";
import { nameOf } from "../text.js";

/**
 * @typedef {object} Site
 * @property {RegExp} hosts
 * @property {string} extractors The names yt-dlp has for the site, as patterns.
 * @property {string} [search] How a search is written.
 */

/** @type {Record<string, Site>} */
export const sites = {
  youtube: { hosts: /^(?:(?:www|m|music)\.)?youtube\.com$|^youtu\.be$/, extractors: "youtube(:.*)?", search: "ytsearch" },
  soundcloud: { hosts: /^(?:(?:www|m|on|api|api-v2)\.)?soundcloud\.com$/, extractors: "soundcloud(:.*)?", search: "scsearch" },
  bandcamp: { hosts: /^(?:[\w-]+\.)?bandcamp\.com$/, extractors: "bandcamp(:.*)?" }
};

/** The site a link belongs to, whether it is switched on or not. @param {URL} url */
export const siteOf = url => Object.keys(sites).find(name => sites[name].hosts.test(url.hostname)) ?? null;

/** A Node.js that solves YouTube's riddles needs a gigabyte of address space before it does anything. */
const limits = { memory: 1024, cpu: 120 };

const fields = "title,track,artist,artists,uploader,channel,duration,webpage_url,url,live_status,_type";

/** So many failures in a row mean that a site has changed, and not that one video is gone. */
const manyFailures = 5;

/** What yt-dlp says when only this one link is at fault. */
const theirFault = /\b(?:private|unavailable|not available|removed|deleted|members-only|sign in|age|premium|copyright|country|does not exist|404|drm)\b/i;

/** yt-dlp puts the parts of a stream into the folder it runs in, always under the same names. So each one gets its own. */
const ownFolder = () => mkdtemp(join(tmpdir(), "yt-dlp-"));
/** @param {string} folder */
const remove = folder => rm(folder, { recursive: true, force: true });

export class YtDlp {
  #failures = 0;
  /** @type {string | null} */
  #cookies = null;

  /**
   * @param {object} options
   * @param {string[]} options.sites
   * @param {string | null} options.cookiesFile
   * @param {number} options.playlist The most tracks of one playlist.
   * @param {string | null} options.dataDir
   * @param {import("../log.js").Log} options.log
   * @param {import("../health.js").Health} [options.health]
   * @param {Record<string, Site>} [options.known] For the tests, which have a site of their own.
   */
  constructor({ sites: names, cookiesFile, playlist, dataDir, log, health, known = sites }) {
    this.sites = names.map(name => known[name]);
    this.cookiesFile = cookiesFile;
    this.playlist = playlist;
    this.dataDir = dataDir;
    this.log = log;
    this.health = health;
  }

  async start() {
    const version = (await run("yt-dlp", ["--ignore-config", "--version"], { ...limits, seconds: 30, bytes: 1000 })).trim();
    const age = (Date.now() - Date.parse(version.replace(/^(\d{4})\.(\d\d)\.(\d\d).*$/, "$1-$2-$3"))) / 86_400_000;
    if (age > 60) this.log.warn(`yt-dlp ${version} is ${Math.round(age)} days old. Sites change often: update it`);
    else this.log.info(`yt-dlp ${version}`);
    // Says at the start, not at the first track, that there is no room for the parts.
    await remove(await ownFolder());
    if (this.cookiesFile && this.dataDir) {
      // yt-dlp writes the cookies back when it ends. It gets a copy, so the operator's file may be read-only.
      this.#cookies = join(this.dataDir, "yt-dlp-cookies.txt");
      const [theirs, copy] = await Promise.all([stat(this.cookiesFile), stat(this.#cookies).catch(() => null)]);
      if (!copy || theirs.mtimeMs > copy.mtimeMs) await copyFile(this.cookiesFile, this.#cookies);
    }
  }

  /** @param {URL} url */
  takes(url) { return this.sites.some(({ hosts }) => hosts.test(url.hostname)); }

  /** What every call has in common. Everything a stranger wrote comes after `--`, where nothing is an option. @param {string} target */
  #arguments(target) {
    return [
      "--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--color", "never", "--no-progress", "--no-warnings",
      "--use-extractors", this.sites.map(({ extractors }) => extractors).join(","),
      "--js-runtimes", `node:${process.execPath}`, "--socket-timeout", "15", "--retries", "3", "--no-playlist",
      ...(this.#cookies ? ["--cookies", this.#cookies] : []), "--", target
    ];
  }

  /**
   * What yt-dlp knows about a link or a search, without fetching any sound.
   * @param {string} target
   * @param {number} most
   * @param {AbortSignal} signal
   * @returns {Promise<{ tracks: import("./index.js").Track[], more: boolean }>}
   */
  async #ask(target, most, signal) {
    let text;
    try {
      // One more than is taken tells whether there would be more.
      text = await run("yt-dlp", ["--flat-playlist", "--playlist-items", `1:${most + 1}`, "--print", `%(.{${fields}})j`, ...this.#arguments(target)],
        { ...limits, seconds: 40, bytes: 4 * 1024 * 1024, signal });
      this.#worked();
    } catch (error) {
      if (signal.aborted) throw error;
      throw this.#failed(error);
    }
    const found = text.split("\n").filter(Boolean).flatMap(line => {
      const entry = JSON.parse(line);
      const address = entry.webpage_url ?? entry.url;
      const url = typeof address === "string" && URL.canParse(address) ? new URL(address) : null;
      if (!url || !this.takes(url)) return [];
      const seconds = Number(entry.duration) > 0 ? Number(entry.duration) : null;
      const title = entry.track ?? entry.title ?? nameOf(url).replaceAll("-", " ");
      const artist = entry.artists?.join(", ") ?? entry.artist ?? (entry.uploader ?? entry.channel)?.replace(/ - Topic$/, "") ?? null;
      return [{ source: "ytdlp", ref: url.href, title, artist, seconds, live: entry.live_status === "is_live" }];
    });
    return { tracks: found.slice(0, most), more: found.length > most };
  }

  /** @param {URL} url @param {{ signal: AbortSignal }} options @returns {Promise<import("./index.js").Resolved>} */
  async resolve(url, { signal }) {
    const { tracks, more } = await this.#ask(url.href, this.playlist, signal);
    if (tracks.length === 0) throw new Refusal("There is nothing to play behind this link.");
    return { tracks, ...(more ? { note: `I took the first ${this.playlist}, which is the most I take of a playlist.` } : {}) };
  }

  /** @param {string} text @param {{ signal: AbortSignal }} options */
  async search(text, { signal }) {
    const search = this.sites.find(site => site.search)?.search;
    if (!search) return [];
    return (await this.#ask(`${search}5:${text}`, 5, signal)).tracks.filter(({ live }) => !live);
  }

  /** @param {import("./index.js").Track} track @param {{ signal: AbortSignal }} options */
  async open(track, { signal }) {
    if (!this.takes(new URL(track.ref))) throw new Refusal("Links to this site are switched off here.");
    // It fetches as fast as the bot reads, for a radio as long as it plays.
    const cwd = await ownFolder();
    const program = new Program("yt-dlp", ["--quiet", "--format", "bestaudio/best", "--output", "-", ...this.#arguments(track.ref)], { ...limits, cpu: 600, cwd });
    program.ended.then(() => remove(cwd)).catch(error => this.log.warn("A temporary folder was not removed", error));
    program.stdin.end();
    const end = () => { program.stop(); };
    signal.addEventListener("abort", end, { once: true });
    if (signal.aborted) end();
    const sound = program.stdout;
    let any = false;
    const self = this;
    async function* bytes() {
      try {
        for await (const part of sound) {
          any = true;
          yield part;
        }
        const fault = await program.ended;
        if (fault && !signal.aborted) throw any ? fault : self.#failed(fault);
        self.#worked();
      } finally {
        signal.removeEventListener("abort", end);
        await program.stop();
      }
    }
    return Readable.from(bytes(), { objectMode: false });
  }

  #worked() {
    this.#failures = 0;
    this.health?.fine("ytdlp");
  }

  /** @param {unknown} error */
  #failed(error) {
    if (!(error instanceof ProgramError)) return error;
    this.log.warn("yt-dlp could not do it", error);
    if (theirFault.test(error.message)) return new Refusal("The site does not let me play this one.", { cause: error });
    if (++this.#failures >= manyFailures)
      this.health?.trouble("ytdlp", `yt-dlp failed ${this.#failures} times in a row. A site may have changed: update yt-dlp`);
    return new Refusal("I could not get this from the site.", { cause: error });
  }
}

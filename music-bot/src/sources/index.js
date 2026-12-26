// Where music comes from. Each source is one file with the same few methods, and this one asks them in turn:
//
//   takes(url)                  whether a link belongs to this source
//   resolve(url, { signal })    what is behind the link: { tracks, note }
//   search(words, { signal })   the best tracks for a few words, or none
//   open(track, { signal })     the sound of a track: a stream of bytes, or a file for the library
//
// A track is plain data, so that the queue survives a restart. A new source needs those methods, a place in
// `createSources` and a field in the configuration.
import { Refusal } from "../refusal.js";
import { Library } from "./library.js";
import { Links } from "./links.js";
import { Spotify } from "./spotify.js";
import { YtDlp, siteOf } from "./ytdlp.js";
import { Download } from "../net/download.js";

/**
 * @typedef {object} Track
 * @property {string} source The name of the source that opens it.
 * @property {string} ref What the source needs to find it again: an address, or a path in the library.
 * @property {string} title
 * @property {string | null} artist
 * @property {number | null} seconds Null when nobody knows, as for a station.
 * @property {boolean} [live]
 *
 * @typedef {object} Options
 * @property {AbortSignal} signal
 *
 * @typedef {{ tracks: Track[], note?: string }} Resolved `note` is a sentence about what was left out.
 *
 * @typedef {object} Source
 * @property {(url: URL) => boolean} [takes]
 * @property {(url: URL, options: Options) => Promise<Resolved>} [resolve]
 * @property {(words: string, options: Options) => Promise<Track[]>} [search]
 * @property {(track: Track, options: Options) => Promise<import("../sound/decode.js").Input>} open
 * @property {() => Promise<void>} [start]
 * @property {() => void} [stop]
 */

/**
 * The first link in what a member wrote, or null when it is just words.
 * @param {string} text
 */
export function addressIn(text) {
  const link = (/<?\bhttps?:\/\/\S+/i.exec(text)?.[0] ?? text).replace(/^<(.*)>$/, "$1");
  const spotify = /^spotify:(track|album|playlist):([A-Za-z0-9]+)$/.exec(link);
  const full = spotify ? `https://open.spotify.com/${spotify[1]}/${spotify[2]}` : /^(?:[\w-]+\.)+[a-z]{2,}\/\S+$/i.test(link) ? `https://${link}` : link;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(full)) return null;
  if (!URL.canParse(full)) throw new Refusal("I cannot read this link.");
  const url = new URL(full);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Refusal("I take only links that start with https://.");
  if (url.username || url.password) throw new Refusal("This link holds a password. I do not take such links.");
  return url;
}

export class Sources {
  /**
   * @param {Record<string, Source>} sources In the order in which they are asked.
   * @param {Library | null} [library]
   */
  constructor(sources, library = null) {
    this.sources = sources;
    this.library = library;
  }

  async start() { await Promise.all(Object.values(this.sources).map(source => source.start?.())); }
  stop() { for (const source of Object.values(this.sources)) source.stop?.(); }

  /**
   * The tracks for a link or a few words. Throws a Refusal when there are none.
   * @param {string} text
   * @param {Options} options
   * @returns {Promise<Resolved>}
   */
  async resolve(text, options) {
    const url = addressIn(text);
    if (!url) {
      const [best] = await this.search(text, options);
      return { tracks: [best] };
    }
    const source = Object.values(this.sources).find(candidate => candidate.takes?.(url));
    if (source?.resolve) return source.resolve(url, options);
    throw new Refusal(siteOf(url) || Spotify.isSpotify(url) ? "Links to this site are switched off here." : "Links are switched off here.");
  }

  /**
   * The first source that finds something decides, so the operator's own library goes first.
   * @param {string} words
   * @param {Options} options
   */
  async search(words, options) {
    const able = Object.values(this.sources).filter(({ search }) => search);
    if (able.length === 0) throw new Refusal("I cannot search here. Give me a link.");
    for (const source of able) {
      const found = await /** @type {Required<Source>} */ (source).search(words, options);
      if (found.length) return found;
    }
    throw new Refusal("I found nothing for these words.");
  }

  /** @param {Track} track @param {Options} options */
  open(track, options) {
    const source = this.sources[track.source];
    if (!source) throw new Refusal("The source of this track is switched off now.");
    return source.open(track, options);
  }
}

/**
 * @param {import("../config.js").Config} config
 * @param {{ dataDir: string | null, log: import("../log.js").Log, health?: import("../health.js").Health }} options
 */
export function createSources(config, { dataDir, log, health }) {
  const download = new Download({ trustedHosts: config.links.trustedHosts, maxMegabytes: config.limits.megabytes });
  const library = config.library ? new Library({ ...config.library, dataDir, log, health }) : null;
  const ytdlp = config.ytdlp.enabled ? new YtDlp({ ...config.ytdlp, playlist: config.limits.playlist, dataDir, log, health }) : null;
  const searchable = [library, ytdlp].filter(source => source !== null);
  /** @type {Record<string, Source>} */
  const sources = {};
  if (library) sources.library = library;
  if (config.spotify) sources.spotify = new Spotify({ download, playlist: config.limits.playlist, searchable, log });
  if (ytdlp) sources.ytdlp = ytdlp;
  if (config.links.enabled) sources.link = new Links({ download });
  return new Sources(sources, library);
}

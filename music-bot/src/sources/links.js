// Links to an audio file, a radio station or an HLS stream.
import { Readable } from "node:stream";
import { isHls, lengthOfHls, readHls } from "../net/hls.js";
import { ProgramError } from "../programs.js";
import { Refusal } from "../refusal.js";
import { describe } from "../sound/decode.js";
import { nameOf } from "../text.js";
import { Spotify } from "./spotify.js";
import { siteOf } from "./ytdlp.js";

/** @typedef {import("../net/download.js").Found} Found */

/** The first address in a .pls or .m3u file, which many stations give out instead of their stream. @param {string} text */
const firstAddress = text => /^(?:File\d+=)?\s*(https?:\/\/\S+)\s*$/im.exec(text)?.[1] ?? null;

export class Links {
  /** @param {{ download: import("../net/download.js").Download }} options */
  constructor({ download }) { this.download = download; }

  /** Every link that no other source knows, even when that source is switched off. @param {URL} url */
  takes(url) { return !siteOf(url) && !Spotify.isSpotify(url); }

  /**
   * Follows a link to something that has a sound: a file, a station, or the text of an HLS playlist.
   * @param {string | URL} address
   * @param {{ signal: AbortSignal }} options
   * @param {boolean} [again] Whether a playlist may still lead on.
   * @returns {Promise<Found & { hls: string | null }>}
   */
  async #reach(address, { signal }, again = true) {
    const found = await this.download.open(address, { signal });
    const { type, url } = found;
    if (type === "text/html" || type === "application/xhtml+xml") {
      found.body.destroy();
      throw new Refusal("This link leads to a web page. I need one that leads to the sound itself.");
    }
    if (!/mpegurl|scpls/.test(type) && !/\.(m3u8?|pls)$/i.test(url.pathname)) return { ...found, hls: null };
    const text = await this.download.text(found);
    if (isHls(type, text) || /^#EXT-X-/m.test(text)) return { ...found, hls: text };
    const next = again && firstAddress(text);
    if (!next) throw new Refusal("I found no address of a sound in the playlist behind this link.");
    return this.#reach(next, { signal }, false);
  }

  /** @param {URL} url @param {{ signal: AbortSignal }} options @returns {Promise<import("./index.js").Resolved>} */
  async resolve(url, options) {
    // Ends the connection as soon as enough is known.
    const enough = new AbortController();
    const signal = AbortSignal.any([options.signal, enough.signal]);
    const { download } = this;
    const track = { source: "link", ref: url.href, title: nameOf(url), artist: null };
    try {
      const found = await this.#reach(url, { signal });
      if (found.hls !== null) {
        const seconds = await lengthOfHls(found.url, found.hls, { download, signal });
        return { tracks: [{ ...track, seconds, live: seconds === null }] };
      }
      // A station sends without end, and it says its name.
      if (found.station) return { tracks: [{ ...track, title: found.station, seconds: null, live: true }] };
      const { title, artist, seconds, bitRate } = await describe(found.body, { signal });
      const guess = found.length && bitRate ? found.length * 8 / bitRate : null;
      return { tracks: [{ ...track, title: title ?? track.title, artist, seconds: seconds ?? guess }] };
    } catch (error) {
      if (error instanceof ProgramError && !options.signal.aborted) throw new Refusal("There is no sound I can read behind this link.", { cause: error });
      throw error;
    } finally { enough.abort(); }
  }

  /** @param {import("./index.js").Track} track @param {{ signal: AbortSignal }} options */
  async open(track, { signal }) {
    const found = await this.#reach(track.ref, { signal });
    return found.hls === null ? found.body : Readable.from(readHls(found.url, found.hls, { download: this.download, signal }), { objectMode: false });
  }
}

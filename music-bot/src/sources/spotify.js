// Links to Spotify, of which only the names are used. The sound at Spotify is protected, and the bot does not touch it.
// It reads which track a link means and looks for the same recording in the other sources.
//
// The names come from the page behind the link: its Open Graph tags, which are there so that other programs can show
// a preview. No account and no key are needed. Spotify's documented ways do not serve here: oEmbed gives the title
// without the artist and the length, and the terms of the Web API forbid joining it with another service's content.
import { Refusal } from "../refusal.js";
import { bestMatch, searchFor } from "./match.js";

const atOnce = 3;

/** @type {Record<string, string>} */
const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** @param {string} text */
const decode = text => text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(\w+));/gi, (whole, hex, number, name) => {
  if (name) return entities[name.toLowerCase()] ?? whole;
  const code = parseInt(hex ?? number, hex ? 16 : 10);
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});

/**
 * The tags of a page, in their order.
 * @param {string} html
 * @returns {[string, string][]}
 */
export function metaTags(html) {
  return (html.match(/<meta\s[^>]*>/gi) ?? []).flatMap(tag => {
    const name = /\s(?:name|property)="([^"]*)"/i.exec(tag)?.[1];
    const content = /\scontent="([^"]*)"/i.exec(tag)?.[1];
    return name && content !== undefined ? [/** @type {[string, string]} */ ([name, decode(content)])] : [];
  });
}

/** @typedef {{ title: string, artist: string, seconds: number }} Wanted */

export class Spotify {
  /**
   * @param {object} options
   * @param {import("../net/download.js").Download} options.download
   * @param {number} options.playlist The most tracks of an album or a playlist.
   * @param {(import("./library.js").Library | import("./ytdlp.js").YtDlp)[]} options.searchable
   * @param {import("../log.js").Log} options.log
   * @param {string} [options.site] For the tests, which have a page of their own.
   */
  constructor({ download, playlist, searchable, log, site = "https://open.spotify.com" }) {
    this.download = download;
    this.playlist = playlist;
    this.searchable = searchable;
    this.log = log;
    this.site = site;
  }

  /** @param {URL} url */
  static isSpotify(url) { return /(^|\.)spotify\.(?:com|link)$/.test(url.hostname); }

  /** @param {URL} url */
  takes(url) { return Spotify.isSpotify(url); }

  /** @param {string} kind @param {string} id @param {AbortSignal} signal */
  async #tags(kind, id, signal) {
    const enough = new AbortController();
    try {
      const { body } = await this.download.open(`${this.site}/${kind}/${id}`, { signal: AbortSignal.any([signal, enough.signal]) });
      let html = "";
      // The tags are in the head. The rest of the page is not even fetched.
      for await (const part of body.setEncoding("utf8")) {
        html += part;
        if (html.includes("</head>") || html.length > 512 * 1024) break;
      }
      return metaTags(html);
    } finally { enough.abort(); }
  }

  /** @param {string} id @param {AbortSignal} signal @returns {Promise<Wanted>} */
  async #track(id, signal) {
    const tags = new Map((await this.#tags("track", id, signal)).reverse());
    const title = tags.get("og:title");
    const artist = tags.get("music:musician_description");
    const seconds = Number(tags.get("music:duration"));
    if (!title || !artist || !(seconds > 0)) throw new Refusal("Spotify does not tell me the title, the artist and the length of this one.");
    return { title, artist, seconds };
  }

  /** @param {URL} url @param {{ signal: AbortSignal }} options @returns {Promise<import("./index.js").Resolved>} */
  async resolve(url, { signal }) {
    const [, kind, id] = /^\/(?:intl-[a-z-]+\/)?(track|album|playlist)\/([A-Za-z0-9]{10,40})\/?$/.exec(url.pathname) ?? [];
    if (!kind) throw new Refusal("Of Spotify I take links to a track, an album or a playlist.");
    if (this.searchable.length === 0) throw new Refusal("From Spotify I can only read names, and I have no library or site to look for them in.");
    if (kind === "track") {
      const wanted = await this.#track(id, signal);
      const found = await this.#find(wanted, this.searchable, signal);
      if (!found) throw new Refusal(`I found no good match for “${wanted.title}” by ${wanted.artist}, so I play nothing.`);
      return { tracks: [found] };
    }

    const tags = await this.#tags(kind, id, signal);
    const all = tags.flatMap(([name, content]) => (name === "music:song" ? /\/track\/(\w+)$/.exec(content)?.[1] ?? [] : []));
    if (all.length === 0) throw new Refusal("Spotify does not tell me what is on this one.");
    const count = Number(new Map(tags).get("music:song_count"));
    const songs = all.slice(0, this.playlist);
    /** @type {(import("./index.js").Track | string | null)[]} */
    const results = new Array(songs.length).fill(null);
    const waiting = songs.entries();
    // The library answers at once. What is not in it is looked for when its turn comes: a search takes seconds.
    const [quick, slow] = [this.searchable.filter(source => !("sites" in source)), this.searchable.some(source => "sites" in source)];
    await Promise.all(Array.from({ length: atOnce }, async () => {
      for (const [at, song] of waiting) {
        const wanted = await this.#track(song, signal).catch(error => {
          if (signal.aborted) throw error;
          return null;
        });
        if (!wanted) continue;
        results[at] = await this.#find(wanted, quick, signal)
          ?? (slow ? { source: "spotify", ref: song, ...wanted } : `${wanted.title} by ${wanted.artist}`);
      }
    }));
    const tracks = results.filter(result => result !== null && typeof result === "object");
    const missing = results.filter(result => typeof result === "string");
    const unread = results.filter(result => result === null).length;
    if (tracks.length === 0) throw new Refusal(missing.length ? "I found no good match for any of these tracks." : "Spotify does not tell me what is on this one.");
    const notes = [];
    if (missing.length) notes.push(`No good match for ${missing.length}: ${missing.slice(0, 5).join("; ")}${missing.length > 5 ? "; …" : ""}.`);
    if (unread) notes.push(`Spotify told me nothing about ${unread}.`);
    if (all.length > songs.length) notes.push(`I took the first ${songs.length}, which is the most I take of a playlist.`);
    else if (count > all.length) notes.push(`Spotify's page names only the first ${all.length} of ${count}.`);
    return { tracks, ...(notes.length ? { note: notes.join(" ") } : {}) };
  }

  /**
   * The same recording in another source, or null.
   * @param {Wanted} wanted
   * @param {typeof this.searchable} sources
   * @param {AbortSignal} signal
   */
  async #find(wanted, sources, signal) {
    for (const source of sources) {
      const match = bestMatch(wanted, await source.search(searchFor(wanted), { signal }));
      if (match) return match;
    }
    return null;
  }

  /** A track of an album or a playlist, whose turn has come. @param {import("./index.js").Track} track @param {{ signal: AbortSignal }} options */
  async open({ title, artist, seconds }, options) {
    const found = await this.#find({ title, artist: artist ?? "", seconds: seconds ?? 0 }, this.searchable, options.signal);
    if (!found) throw new Refusal("I found no good match for it.");
    const source = this.searchable.find(source => ("sites" in source ? "ytdlp" : "library") === found.source);
    return /** @type {NonNullable<typeof source>} */ (source).open(found, options);
  }
}

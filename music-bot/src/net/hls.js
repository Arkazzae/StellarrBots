// HTTP Live Streaming: a playlist of short files, which for a station grows while it plays. The files are fetched one
// after the other and joined, and ffmpeg gets one stream. ffmpeg could do this by itself, but then it would be ffmpeg
// that opens the addresses a stranger wrote into the playlist, and it does not check where they lead.
import { setTimeout as delay } from "node:timers/promises";
import { Refusal } from "../refusal.js";

/** A station is joined this many files before its end, as the standard advises. */
const behind = 3;
const secondsWithoutNews = 60;

/** @param {string} type @param {string} text */
export const isHls = (type, text) => /mpegurl/.test(type) && /^#EXT-X-/m.test(text);

/** @param {string} line The part after the colon: NAME=value,NAME="value" */
const attributes = line => Object.fromEntries([...line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)].map(([, name, value]) => [name, value.replace(/^"|"$/g, "")]));

/**
 * The address of the playlist to play, from a playlist of playlists: one with sound alone if there is one, and
 * otherwise the smallest. Null when `text` is a playlist of files already.
 * @param {string} text
 * @param {URL} base
 */
export function choose(text, base) {
  const lines = text.split(/\r?\n/);
  const media = lines.filter(line => line.startsWith("#EXT-X-MEDIA:")).map(line => attributes(line.slice(13)))
    .filter(({ TYPE, URI }) => TYPE === "AUDIO" && URI);
  const alone = media.find(({ DEFAULT }) => DEFAULT === "YES") ?? media[0];
  if (alone) return new URL(alone.URI, base);
  const variants = lines.flatMap((line, at) => {
    if (!line.startsWith("#EXT-X-STREAM-INF:")) return [];
    const { BANDWIDTH, CODECS = "" } = attributes(line.slice(18));
    const uri = lines.slice(at + 1).find(next => next && !next.startsWith("#"));
    return uri ? [{ uri, rate: Number(BANDWIDTH) || 0, picture: /avc|hvc|hev|vp0?[89]|av01|dvh/.test(CODECS) }] : [];
  });
  if (variants.length === 0) return null;
  const sound = variants.filter(({ picture }) => !picture).sort((a, b) => b.rate - a.rate);
  const best = sound.find(({ rate }) => rate <= 320_000) ?? sound.at(-1) ?? variants.sort((a, b) => a.rate - b.rate)[0];
  return new URL(best.uri, base);
}

/** @param {string} text @param {URL} base */
export function parse(text, base) {
  const lines = text.split(/\r?\n/).map(line => line.trim());
  const value = (/** @type {string} */ tag) => lines.find(line => line.startsWith(`${tag}:`))?.slice(tag.length + 1);
  if (lines.some(line => line.startsWith("#EXT-X-KEY:") && attributes(line.slice(11)).METHOD !== "NONE"))
    throw new Refusal("This stream is encrypted, so I leave it alone.");
  if (lines.some(line => line.startsWith("#EXT-X-BYTERANGE:"))) throw new Refusal("I cannot play this kind of stream.");
  const map = value("#EXT-X-MAP");
  const files = lines.filter(line => line && !line.startsWith("#"));
  return {
    first: Number(value("#EXT-X-MEDIA-SEQUENCE")) || 0,
    head: map ? new URL(attributes(map).URI, base) : null,
    files: files.map(file => new URL(file, base)),
    ended: lines.includes("#EXT-X-ENDLIST"),
    pause: Math.min(Math.max(Number(value("#EXT-X-TARGETDURATION")) || 6, 1), 30),
    seconds: lines.filter(line => line.startsWith("#EXTINF:")).reduce((sum, line) => sum + (parseFloat(line.slice(8)) || 0), 0)
  };
}

/**
 * @param {URL} address
 * @param {string} text The playlist behind it.
 * @param {{ download: import("./download.js").Download, signal: AbortSignal }} options
 */
async function playlist(address, text, { download, signal }) {
  const chosen = choose(text, address);
  if (!chosen) return { url: address, list: parse(text, address) };
  const found = await download.open(chosen, { signal });
  return { url: found.url, list: parse(await download.text(found), found.url) };
}

/** How long it is, or null for a station. @param {Parameters<typeof playlist>} args */
export async function lengthOfHls(...args) {
  const { list } = await playlist(...args);
  return list.ended ? list.seconds : null;
}

/**
 * The bytes of all files in their order.
 * @param {Parameters<typeof playlist>} args
 */
export async function* readHls(...args) {
  const { download, signal } = args[2];
  const budget = download.budget();
  let { url, list } = await playlist(...args);
  let next = list.ended ? list.first : Math.max(list.first, list.first + list.files.length - behind);
  let news = performance.now();
  if (list.head) yield* (await download.open(list.head, { signal, budget })).body;
  for (;;) {
    for (; next < list.first + list.files.length; next++) {
      yield* (await download.open(list.files[next - list.first], { signal, budget })).body;
      news = performance.now();
    }
    if (list.ended) return;
    if (performance.now() - news > secondsWithoutNews * 1000) throw new Error(`the station sent nothing new for ${secondsWithoutNews} seconds`);
    await delay(list.pause * 500, undefined, { signal });
    const found = await download.open(url, { signal });
    list = parse(await download.text(found), found.url);
    // The bot was away for longer than the station remembers, or the station has started to count afresh.
    if (next < list.first || next > list.first + list.files.length) next = Math.max(list.first, list.first + list.files.length - behind);
  }
}

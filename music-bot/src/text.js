// Text that ends up in a channel. Titles come from files and sites that strangers fill, so everything that is not
// written in this repository goes through `foreign()` before it is shown.
import { escapeText } from "@stellarr/sdk/bots";

/** The instance counts a message in UTF-16 units, which is what `String.length` counts. */
export const messageLimit = 2000;

/**
 * One visible line: no control, direction or invisible characters, no line breaks, no towers of accents.
 * @param {unknown} text
 */
export function clean(text) {
  return String(text ?? "")
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[\p{Cf}\p{Co}\p{Cs}\u034f\u115f\u1160\u2800\u3164\uffa0]/gu, "")
    .replace(/(\p{M}{3})\p{M}+/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * At most `limit` UTF-16 units, cut between characters and marked with an ellipsis.
 * @param {string} text
 * @param {number} limit
 */
export function shorten(text, limit) {
  if (text.length <= limit) return text;
  let kept = "";
  for (const { segment } of graphemes.segment(text)) {
    if (kept.length + segment.length > limit - 1) break;
    kept += segment;
  }
  return kept.trimEnd() + "…";
}

/**
 * Text from outside, ready for a message: one line, not too long, and `escapeText` of the SDK last, so that none of it
 * is read as formatting, an emoji or a link.
 * @param {unknown} text
 * @param {number} [limit]
 */
export const foreign = (text, limit = 80) => escapeText(shorten(clean(text), limit));

/**
 * "1 track", "5 tracks".
 * @param {number} count
 * @param {string} one
 * @param {string} [more]
 */
export const counted = (count, one, more = `${one}s`) => `${count} ${count === 1 ? one : more}`;

/** 225 as "3:45", 3723 as "1:02:03". @param {number} seconds */
export function length(seconds) {
  const whole = Math.max(0, Math.round(seconds));
  const [hours, minutes, rest] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
  const two = (/** @type {number} */ part) => String(part).padStart(2, "0");
  return hours ? `${hours}:${two(minutes)}:${two(rest)}` : `${minutes}:${two(rest)}`;
}

/** The length of a track in brackets, or nothing when nobody knows it. @param {{ seconds: number | null, live?: boolean }} track */
const lengthOf = ({ seconds, live }) => (live ? " (live)" : seconds === null ? "" : ` (${length(seconds)})`);

/** A track in a message: "**Title** by Artist (3:45)". @param {import("./sources/index.js").Track} track */
export const named = track => `**${foreign(track.title)}**${track.artist ? ` by ${foreign(track.artist, 60)}` : ""}${lengthOf(track)}`;

/** A track as plain text of at most 128 characters, for the voice channel. @param {import("./sources/index.js").Track} track */
export const label = track => shorten(clean(track.artist ? `${track.artist} - ${track.title}` : track.title), 128);

/** "My song" for https://example.com/music/My%20song.mp3 @param {URL} url */
export function nameOf(url) {
  const last = url.pathname.split("/").filter(Boolean).at(-1) ?? "";
  let name = last;
  try { name = decodeURIComponent(last); } catch { /* shown as it is */ }
  return name.replace(/\.\w{2,5}$/, "") || url.hostname;
}

/**
 * Lines up to the limit of a message, and a word about the rest.
 * @param {string[]} lines
 * @param {string} more
 */
export function fit(lines, more) {
  let text = "";
  for (const line of lines) {
    const longer = text === "" ? line : `${text}\n${line}`;
    if (longer.length > messageLimit - more.length - 1) return `${text}\n${more}`;
    text = longer;
  }
  return text;
}

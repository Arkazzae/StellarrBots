// Text that ends up in a channel. Titles, names and branches come from strangers on public repositories,
// so everything that is not written in this repository goes through `foreign()` before it is shown.
import { escapeText } from "@stellarr/sdk/bots";

/** The instance counts a message in UTF-16 units, which is what `String.length` counts. */
export const messageLimit = 2000;

const hidden = "[hidden]";

/** What a credential looks like. A title or a commit message that holds one must not be repeated. */
const credentials = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----.*/g,
  /\bgithub_pat_\w{20,}/g,
  /\bgh[a-z]_\w{20,}/g,
  /\bglpat-[\w-]{16,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bxox[a-z]-[\w-]{10,}/g,
  /\b(?:sk|pk|rk)[-_][\w-]{20,}/g,
  /\bA(?:KIA|SIA)[A-Z0-9]{16}\b/g,
  /\bAIza[\w-]{30,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g,
  /(?<=\/api\/webhooks\/[\w-]+\/)[^\s/?#]+/g,
  /(?<=:\/\/)[^\s/@:]*:[^\s/@]+(?=@)/g,
  // Anything else long and random: letters of both cases and digits in one run. A commit's hash is not one.
  /\b(?=\w*[a-z])(?=\w*[A-Z])(?=\w*\d)\w{40,}\b/g
];

/** @param {string} text */
export function withoutCredentials(text) {
  return credentials.reduce((left, pattern) => left.replace(pattern, hidden), text);
}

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
 * Text from outside, ready for a message: one line, no credentials, not too long, and `escapeText` of the SDK last, so
 * that none of it is read as formatting, an emoji or a link.
 * @param {unknown} text
 * @param {number} [limit]
 */
export function foreign(text, limit = 100) {
  return escapeText(shorten(withoutCredentials(clean(text)), limit));
}

/**
 * Text from outside in quotation marks, which it cannot close by itself.
 * @param {unknown} text
 * @param {number} [limit]
 */
export function quoted(text, limit = 100) {
  const inside = foreign(clean(text).replace(/[„”“‟"«»]/g, "'"), limit);
  return inside === "" ? "(no title)" : `“${inside}”`;
}

/**
 * "1 commit", "5 commits".
 * @param {number} count
 * @param {string} one
 * @param {string} more
 */
export const counted = (count, one, more) => `${count} ${count === 1 ? one : more}`;

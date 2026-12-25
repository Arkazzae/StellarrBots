// Small things done to text: names and questions become one harmless line, credentials never get into a log.

const hidden = "[hidden]";

/** What a credential looks like, for the log: a provider may repeat a part of a key in its message. */
const credentials = [
  /\b(?:sk|pk|rk)[-_][\w*-]{8,}/g,
  /\bAIza[\w-]{20,}/g,
  /\bAQ\.[\w-]{20,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g,
  /(?<=:\/\/)[^\s/@:]*:[^\s/@]+(?=@)/g,
  // Anything else long and random: letters of both cases and digits in one run.
  /\b(?=\w*[a-z])(?=\w*[A-Z])(?=\w*\d)\w{40,}\b/g
];

/** @param {string} text */
export function withoutCredentials(text) {
  return credentials.reduce((left, pattern) => left.replace(pattern, hidden), text);
}

/**
 * One visible line: no control, direction or invisible characters and no line breaks.
 * @param {unknown} text
 */
export function clean(text) {
  return String(text ?? "")
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    // The joiner stays: it holds emoji such as a family together.
    .replace(/(?!\u200d)[\p{Cf}\p{Co}\p{Cs}\u034f\u115f\u1160\u2800\u3164\uffa0]/gu, "")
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
  // Only as much as can be kept is taken apart: a message may be 100,000 characters long.
  for (const { segment } of graphemes.segment(text.slice(0, limit + 64))) {
    if (kept.length + segment.length > limit - 1) break;
    kept += segment;
  }
  return kept.trimEnd() + "…";
}

/** How many places a text takes in a block of code, where every character is one wide. @param {string} text */
export const width = text => [...graphemes.segment(text)].length;

/** "1 model", "5 models". @param {number} count @param {string} one @param {string} [more] */
export const counted = (count, one, more = `${one}s`) => `${count} ${count === 1 ? one : more}`;

/** "820 KB", "4.2 MB" @param {number} bytes */
export function size(bytes) {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 999_500) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

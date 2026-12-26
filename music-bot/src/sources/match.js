// Words and titles, compared the way a person would: without case, accents and punctuation.
//
// `same` decides whether two entries are one recording. It is strict on purpose: playing nothing and saying so is
// better than playing a cover or a live version that nobody asked for.

/** Letters that Unicode does not take apart into a letter and an accent. @type {Record<string, string>} */
const plain = { ł: "l", ø: "o", đ: "d", ð: "d", þ: "th", ß: "ss", æ: "ae", œ: "oe", ı: "i" };

/** @param {string} text */
export const words = text => text.normalize("NFKD").toLowerCase()
  .replace(/\p{M}/gu, "").replace(/[łøđðþßæœı]/g, letter => plain[letter])
  .replace(/['’`]/g, "").match(/[\p{L}\p{N}]+/gu) ?? [];

/** Words that mean another recording of the same song when only one side has them. */
const versions = new Set(["live", "remix", "mix", "cover", "karaoke", "instrumental", "acoustic", "demo", "edit", "extended", "slowed", "sped",
  "nightcore", "reverb", "8d", "mashup", "bootleg", "tribute", "rework", "orchestral", "unplugged", "session", "reaction", "tutorial", "lesson"]);

/** @param {{ title: string, artist: string | null }} track */
const versionOf = ({ title, artist }) => words(`${title} ${artist ?? ""}`.replace(/original mix/gi, " ")).filter(word => versions.has(word)).sort().join(" ");

/** What stores and channels add to a title without meaning another recording. */
const decoration = [
  /[([][^)\]]*\b(?:official|video|audio|lyrics?|visuali[sz]er|hd|hq|4k|remaster(?:ed)?|explicit|clean|feat|ft|featuring|with|prod|album version|single version|original mix)\b[^)\]]*[)\]]/gi,
  /\s-\s(?:\d{4}\s)?(?:digital\s)?remaster(?:ed)?(?:\s\d{4})?\b.*$/i,
  /\s-\s(?:single|album) version$/i,
  /\b(?:feat|ft|featuring)\.?\s.*$/i
];

/** @param {string} title */
const bare = title => words(decoration.reduce((left, pattern) => left.replace(pattern, " "), title));

/** Of several artists the first is enough: stores do not agree about the others. @param {string} artist */
const firstOf = artist => words(artist.split(/,|&| feat| ft\.? | x /i)[0]);

/** What to search for to find a track. @param {{ title: string, artist: string }} track */
export const searchFor = ({ title, artist }) => [...firstOf(artist), ...bare(title)].join(" ");

/**
 * @typedef {{ title: string, artist: string | null, seconds: number | null }} Named
 */

/** The most seconds between two copies of one recording: a different fade or a second of silence. */
const tolerance = 4;

/**
 * Whether `found` is the recording `wanted`. A video often has the artist in its title and the name of a channel as
 * its artist, so the two are looked at together.
 * @param {Named} wanted With an artist and a length.
 * @param {Named} found
 */
export function same(wanted, found) {
  if (!wanted.artist || wanted.seconds === null || found.seconds === null) return false;
  if (Math.abs(wanted.seconds - found.seconds) > tolerance) return false;
  if (versionOf(wanted) !== versionOf(found)) return false;
  const title = bare(wanted.title);
  const artist = firstOf(wanted.artist);
  if (title.length === 0 || artist.length === 0) return false;
  const seen = words(`${found.title} ${found.artist ?? ""}`);
  const all = new Set(seen);
  // Channels write "TheBand" for The Band.
  return title.every(word => all.has(word)) && (artist.every(word => all.has(word)) || seen.join("").includes(artist.join("")));
}

/**
 * The one of `found` that is closest to `wanted`, or null.
 * @template {Named} T
 * @param {Named} wanted
 * @param {T[]} found
 * @returns {T | null}
 */
export function bestMatch(wanted, found) {
  const distance = (/** @type {T} */ { seconds }) => Math.abs((seconds ?? 0) - (wanted.seconds ?? 0));
  return found.filter(track => same(wanted, track)).sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

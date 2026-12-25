// Attachments: what a file is, and whether and how a model gets to see it.
import { extname } from "node:path";
import { reason } from "./log.js";
import { megabyte } from "./providers/provider.js";
import { shorten } from "./text.js";

/**
 * @typedef {object} Attachment As Stellarr describes it.
 * @property {string} id
 * @property {string} name
 * @property {string} type
 * @property {number} size
 * @property {number | null} [width]
 * @property {number | null} [height]
 *
 * @typedef {object} Shown What the model gets of an attachment: the file, its text, or nothing but words.
 * @property {import("./providers/provider.js").FilePart} [part]
 * @property {string} [text]
 *
 * @typedef {(attachment: Attachment, options?: { preview?: boolean }) => Promise<{ bytes: Uint8Array, type: string }>} Read
 */

/** All files of one question together. More would not fit into one request to every provider. */
const together = 12 * megabyte;

/** A text file above this is not even fetched. */
const largestText = megabyte;

/** A picture above this is not fetched either, not even as a preview: where Stellarr has none, it sends the file. */
const largestPicture = 40 * megabyte;

/** The most pixels on a side that every provider takes. */
const longestSide = 8000;

/** @type {[RegExp, "picture" | "pdf" | "audio", string][]} The first bytes, as Latin-1. */
const signatures = [
  [/^\x89PNG\r\n/, "picture", "image/png"],
  [/^\xff\xd8\xff/, "picture", "image/jpeg"],
  [/^GIF8[79]a/, "picture", "image/gif"],
  [/^RIFF[^]{4}WEBP/, "picture", "image/webp"],
  [/^[^]{4}ftyp(?:heic|heix|hevc|heim|heis)/, "picture", "image/heic"],
  [/^[^]{4}ftyp(?:mif1|msf1)/, "picture", "image/heif"],
  [/^[^]{4}ftypavif/, "picture", "image/avif"],
  [/^%PDF-/, "pdf", "application/pdf"],
  [/^RIFF[^]{4}WAVE/, "audio", "audio/wav"],
  [/^FORM[^]{4}AIF[FC]/, "audio", "audio/aiff"],
  [/^fLaC/, "audio", "audio/flac"],
  [/^[^]{4}ftypM4[AB] /, "audio", "audio/m4a"],
  [/^\xff[\xf0\xf1\xf8\xf9]/, "audio", "audio/aac"],
  [/^(?:ID3|\xff[\xe2-\xef\xf2-\xf7\xfa-\xfe])/, "audio", "audio/mpeg"]
];

/**
 * What a file is by its first bytes. The type that comes with it is only what the sender's browser guessed from the
 * name, and a provider refuses the whole question over a wrong one.
 * @param {Uint8Array} bytes
 * @param {string} type The type that came with it, for the two containers that hold sound and films alike.
 */
export function sniff(bytes, type) {
  const start = Buffer.from(bytes.subarray(0, 16)).toString("latin1");
  for (const [pattern, kind, found] of signatures) if (pattern.test(start)) return { kind, type: found };
  if (type.startsWith("audio/")) {
    if (start.startsWith("OggS")) return { kind: /** @type {const} */ ("audio"), type: "audio/ogg" };
    if (start.startsWith("\x1aE\xdf\xa3")) return { kind: /** @type {const} */ ("audio"), type: "audio/webm" };
    if (/^[^]{4}ftyp/.test(start)) return { kind: /** @type {const} */ ("audio"), type: "audio/m4a" };
  }
  return null;
}

const textTypes = /^text\/|[/+](?:json|xml|yaml|x-yaml|toml|javascript|x-javascript|typescript|sql|x-sh|x-shellscript)$/;
const textNames = new Set((".txt .md .log .csv .tsv .json .jsonl .xml .yaml .yml .toml .ini .conf .cfg .env .js .mjs .cjs .jsx .ts .tsx .css .scss " +
  ".html .svg .py .rs .go .java .kt .c .h .cc .cpp .hpp .cs .php .rb .lua .sh .bash .zsh .ps1 .bat .sql .diff .patch .tex .vue .swift .pl .r").split(" "));

/**
 * The word for a file, from the type and the name that came with it.
 * @param {Attachment} attachment
 * @returns {import("./providers/provider.js").FileKind | "text" | "video" | "file"}
 */
export function kindOf({ type, name }) {
  const extension = extname(name).toLowerCase();
  if (type === "application/pdf" || extension === ".pdf") return "pdf";
  if (textTypes.test(type) || textNames.has(extension)) return "text";
  if (type.startsWith("image/")) return "picture";
  if (type.startsWith("audio/")) return "audio";
  return type.startsWith("video/") ? "video" : "file";
}

/** @param {Uint8Array} bytes */
function textOf(bytes) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\0") ? null : text.replace(/\r\n?/g, "\n");
  } catch { return null; }
}

/**
 * Fetches the files a model can take, the most important first, until there are enough.
 * @param {Attachment[]} wanted The most important first.
 * @param {object} options
 * @param {Read} options.read
 * @param {import("./providers/provider.js").Accepts} options.accepts
 * @param {number} options.most
 * @param {number} options.characters How much text may come out of files, all together.
 * @param {AbortSignal} options.signal
 * @param {import("./log.js").Log} options.log
 * @returns {Promise<Map<Attachment, Shown>>} Without an entry for what cannot be shown.
 */
export async function load(wanted, { read, accepts, most, characters, signal, log }) {
  /** @type {Map<Attachment, Shown>} */
  const shown = new Map();
  let bytesLeft = together;
  let charactersLeft = characters;
  for (const attachment of wanted) {
    if (shown.size >= most) break;
    signal.throwIfAborted();
    try {
      const found = await one(attachment);
      if (found?.part) bytesLeft -= found.part.bytes.length;
      if (found?.text) charactersLeft -= found.text.length;
      if (found) shown.set(attachment, found);
    } catch (error) {
      signal.throwIfAborted();
      log.warn("An attachment could not be read", reason(error));
    }
  }
  return shown;

  /** @param {Attachment} attachment @returns {Promise<Shown | null>} */
  async function one(attachment) {
    const kind = kindOf(attachment);
    if (kind === "text") {
      if (attachment.size > largestText || charactersLeft < 200) return null;
      const text = textOf((await read(attachment)).bytes);
      return text === null ? null : { text: shorten(text, charactersLeft) };
    }
    if (kind === "video" || kind === "file") return null;
    const takes = accepts[kind];
    if (!takes) return null;
    const fits = (/** @type {{ bytes: Uint8Array, type: string }} */ file) => {
      const is = sniff(file.bytes, attachment.type);
      const good = is?.kind === kind && takes.types.includes(is.type) && file.bytes.length <= Math.min(takes.largest, bytesLeft);
      return good ? { part: { kind, type: is.type, name: attachment.name, bytes: file.bytes } } : null;
    };
    const small = attachment.size <= Math.min(takes.largest, bytesLeft) && Math.max(attachment.width ?? 0, attachment.height ?? 0) <= longestSide;
    const whole = small ? fits(await read(attachment)) : null;
    if (whole || kind !== "picture" || attachment.size > largestPicture) return whole;
    // The server's own smaller picture, for a large one or a type the model does not take.
    return fits(await read(attachment, { preview: true }));
  }
}

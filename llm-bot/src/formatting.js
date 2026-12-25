// Models write Markdown, whatever they are told. Stellarr formats bold, italic, strikethrough, spoilers and code, and
// shows the rest as typed, so the rest becomes text that reads well: a heading is a bold line, a table a block of code.
import { width } from "./text.js";

const fence = /^(\s*)(`{3,}|~{3,})([^`]*)$/;
const heading = /^ {0,3}#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const rule = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const bullet = /^([ \t]*)[-*+][ \t]+(.*)$/;
const delimiterRow = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** The code spans of a line, which nothing below may touch. */
const codeSpan = /(?<!`)(`+)(?!`)(?:[^]*?[^`])\1(?!`)/g;

/** @param {string} line @param {(text: string) => string} change */
function outsideCode(line, change) {
  let done = "";
  let from = 0;
  for (const { 0: code, index } of line.matchAll(codeSpan)) {
    done += change(line.slice(from, index)) + code;
    from = index + code.length;
  }
  return done + change(line.slice(from));
}

/** A label of up to 500 characters with one pair of brackets inside, and an address with one pair of parentheses. */
const link = /!?\[((?:[^[\]\\\n]|\\.|\[[^[\]\n]{0,200}\]){0,500})\]\(\s*<?((?:[^\s()<>]|\([^\s()]*\))+)>?(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;

/** @param {string} label @param {string} address */
function linkText(label, address) {
  const text = label.trim();
  const bare = (/** @type {string} */ url) => url.replace(/^https?:\/\/(?:www\.)?|\/$/g, "");
  if (text === "" || bare(text) === bare(address)) return address;
  // An address inside the document it came from leads nowhere here.
  return /^[a-z][a-z0-9+.-]*:/i.test(address) ? `${text} (${address})` : text;
}

/** @param {string} line */
const inline = line => outsideCode(line, text => text
  .replace(link, (_, label, address) => linkText(label, address))
  .replace(/<(https?:\/\/[^\s<>]+)>/g, "$1")
  .replace(/<br\s*\/?>/gi, "\n"));

/** The words of a cell or a heading, without the characters that only format. @param {string} text */
const plain = text => {
  const code = /** @type {string[]} */ ([]);
  return inline(text)
    .replace(codeSpan, span => `\0${code.push(span.replace(/^`+ ?| ?`+$/g, "")) - 1}\0`)
    .replace(/(\*\*|__|~~|\|\|)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/(?<![\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])/g, "$1")
    .replace(/\\([!-/:-@[-`{-~])/g, "$1")
    .replace(/\0(\d+)\0/g, (_, at) => code[Number(at)])
    .replace(/\s+/g, " ").trim();
};

/** @param {string} line */
const cells = line => {
  const hidden = line.replace(codeSpan, span => span.replaceAll("|", "\0")).replaceAll("\\|", "\0");
  return hidden.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.replaceAll("\0", "|"));
};

/** @param {string[]} lines The header, the row of dashes and the rows. */
function table([header, dashes, ...rows]) {
  const right = cells(dashes).map(cell => cell.trim().endsWith(":"));
  const centered = cells(dashes).map(cell => /^\s*:-*:\s*$/.test(cell));
  const columns = cells(header).length;
  const all = [header, ...rows].map(row => {
    const found = cells(row).map(plain);
    return Array.from({ length: columns }, (_, at) => found[at] ?? "");
  });
  const widths = Array.from({ length: columns }, (_, at) => Math.max(3, ...all.map(row => width(row[at]))));
  const lines = all.map(row => row.map((cell, at) => {
    const space = " ".repeat(widths[at] - width(cell));
    return right[at] && !centered[at] ? space + cell : cell + space;
  }).join("  ").trimEnd());
  lines.splice(1, 0, widths.map(wide => "-".repeat(wide)).join("  "));
  return lines;
}

/** A block of code whose fence is longer than any inside it. @param {string[]} lines @param {string} [language] */
function codeBlock(lines, language = "") {
  const inside = Math.max(2, ...lines.map(line => /^`*/.exec(line)?.[0].length ?? 0));
  const marker = "`".repeat(inside + 1);
  return [marker + language, ...lines, marker];
}

/**
 * Markdown as Stellarr can show it. Nothing inside code changes.
 * @param {string} markdown
 */
export function toStellarr(markdown) {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  /** @type {string[]} */
  const done = [];
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at];
    const opening = fence.exec(line);
    if (opening) {
      const [, indent, marker, info] = opening;
      const closing = new RegExp(`^\\s*${marker[0]}{${marker.length},}\\s*$`);
      const inside = [];
      while (++at < lines.length && !closing.test(lines[at])) inside.push(lines[at].startsWith(indent) ? lines[at].slice(indent.length) : lines[at].trimStart());
      done.push(...codeBlock(inside, /^\s*([\w+#.-]{1,30})/.exec(info)?.[1]));
      continue;
    }
    if (line.includes("|") && lines[at + 1]?.includes("-") && delimiterRow.test(lines[at + 1]) && cells(line).length === cells(lines[at + 1]).length
      && (cells(line).length > 1 || line.trim().startsWith("|"))) {
      const rows = [line, lines[++at]];
      while (lines[at + 1]?.includes("|")) rows.push(lines[++at]);
      done.push(...codeBlock(table(rows)));
      continue;
    }
    const title = heading.exec(line);
    const item = bullet.exec(line);
    if (rule.test(line)) done.push("");
    else if (title) done.push(plain(title[1]) === "" ? "" : `**${inline(title[1]).replaceAll("**", "")}**`);
    else if (item) {
      const [, indent, text] = item;
      const box = /^\[([ xX])\][ \t]+/.exec(text);
      done.push(`${indent.replaceAll("\t", "  ")}${box ? (box[1] === " " ? "☐" : "☑") : "•"} ${inline(text.slice(box?.[0].length ?? 0))}`);
    } else done.push(inline(line).trimEnd());
  }
  return joined(done);
}

/** Lines as one text, with at most one empty line in a row outside code. @param {string[]} lines */
function joined(lines) {
  let marker = "";
  /** @type {string[]} */
  const kept = [];
  for (const line of lines) {
    const run = /^`{3,}/.exec(line)?.[0] ?? "";
    if (marker === "" ? run !== "" : line === marker) marker = marker === "" ? run : "";
    else if (marker === "" && line.trim() === "" && (kept.at(-1) ?? "").trim() === "") continue;
    kept.push(line);
  }
  return kept.join("\n").trimEnd();
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

/** The backticks a line starts with, when it opens or closes a block of code. @param {string} line */
const markerOf = line => /^`{3,}(?=[^`]*$)/.exec(line)?.[0] ?? "";

/**
 * The line ends of a text up to `limit`. `open` is the first line of the block of code that a line end lies in, or "".
 * `worth` says how good a place it is to cut: 3 between paragraphs, 2 between lines, 1 inside code, 0 not at all.
 * @param {string} text
 * @param {number} limit
 */
function* lineEnds(text, limit) {
  let open = "";
  for (let from = 0, at = text.indexOf("\n"); at >= 0 && at <= limit; from = at + 1, at = text.indexOf("\n", from)) {
    const line = text.slice(from, at);
    const marker = markerOf(line);
    const closes = open !== "" && line.trimEnd() === markerOf(open);
    const opens = open === "" && marker !== "";
    if (opens) open = line;
    if (closes) open = "";
    const paragraph = closes || line === "" || text.startsWith("\n", at + 1) || text.startsWith("```", at + 1);
    yield { at, open, worth: opens ? 0 : open !== "" ? 1 : paragraph ? 3 : 2 };
  }
}

/**
 * Where to cut a text that is longer than `limit`, and the first line of the block of code that the cut goes through.
 * @param {string} text
 * @param {number} limit
 */
function cut(text, limit) {
  let best = { at: 0, open: "", worth: 0 };
  let open = "";
  for (const end of lineEnds(text, limit)) {
    open = end.open;
    const room = limit - (open === "" ? 0 : markerOf(open).length + 1);
    // A part shorter than half a message is worse than a cut in a worse place.
    if (end.at >= limit / 2 && end.at <= room && end.worth > 0 && end.worth >= best.worth) best = end;
  }
  if (best.at > 0) return best;

  // One very long line: after a sentence, else between words, else between characters.
  const room = limit - (open === "" ? 0 : markerOf(open).length + 1);
  const reach = text.slice(0, room);
  const sentence = open === "" ? Math.max(...[". ", "? ", "! "].map(end => reach.lastIndexOf(end))) + 1 : 0;
  for (const at of [sentence, reach.lastIndexOf(" ")]) if (at >= limit / 2) return { at, open };
  return { at: graphemes.segment(text.slice(0, room + 64)).containing(room)?.index || room, open };
}

/**
 * Cuts a text into messages: between paragraphs when possible, then between lines, sentences and words. A block of
 * code that has to be cut is closed in one part and opened again in the next.
 * @param {string} text
 * @param {number} first The most UTF-16 units of the first part.
 * @param {number} [others] The same for the parts after it.
 */
export function split(text, first, others = first) {
  /** @type {string[]} */
  const parts = [];
  let rest = text.trim();
  for (let limit = first; rest.length > limit; limit = others) {
    const { at, open } = cut(rest, limit);
    const part = rest.slice(0, at).trimEnd();
    // Only the white space of the cut itself goes: what follows may be the indentation of code.
    const left = rest.slice(at).replace(/^[ \n]/, "");
    parts.push(open === "" ? part : `${part}\n${markerOf(open)}`);
    rest = open === "" ? left.trim() : `${open}\n${left}`;
  }
  if (rest !== "") parts.push(rest);
  return parts;
}

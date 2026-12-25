// The conversation as the model sees it. Everything somebody else wrote becomes one kind of line, and the bot's own
// messages become its own turns:
//
//   --- Friday, 25 December 2026 ---
//   [14:32] Ada (@ada): Does anybody know this error?
//       (picture “error.png”, 1200×800, it follows)
//   [14:33] Ben (@ben), in reply to Ada at 14:32 (“Does anybody know…”): No, sorry
import { kindOf } from "./files.js";
import { clean, shorten, size } from "./text.js";
import { hour, local } from "./time.js";

/**
 * @typedef {object} Entry One message, whether it comes from the channel or from the bot's memory.
 * @property {string} id
 * @property {"member" | "bot" | "self" | "webhook"} kind
 * @property {string} name
 * @property {string | null} handle
 * @property {string} text
 * @property {number} at
 * @property {boolean} [edited]
 * @property {string | null} [replyTo] The `id` of another message, which need not be among the others.
 * @property {import("./files.js").Attachment[]} [attachments]
 */

const indent = "    ";

/** The further lines of a message are indented, so that nobody can write a line that looks like somebody else's. @param {string} text */
const indented = text => text.replace(/\r\n?|[\u2028\u2029\u0085]/g, "\n").replace(/\n/g, `\n${indent}`);

/** @param {Entry} entry */
const nameOf = entry => shorten(clean(entry.name).replace(/[[\]()@:]/g, "").trim(), 40) || "Somebody";

/** @param {Entry} entry */
function author(entry) {
  const label = entry.kind === "bot" ? ", another bot" : entry.kind === "webhook" ? ", an automatic message" : "";
  const inside = `${entry.handle ? `@${clean(entry.handle)}` : ""}${label}`.replace(/^, /, "");
  return inside === "" ? nameOf(entry) : `${nameOf(entry)} (${inside})`;
}

/** What a message costs of the budget. @param {Entry} entry */
const cost = entry => entry.text.length + 60;

/**
 * The messages that fit into the budget, from the newest back. The last one is the question: it always stays whole,
 * and so does the message it replies to, though that one may be shortened.
 * @param {Entry[]} entries Oldest first.
 * @param {number} characters
 */
export function fit(entries, characters) {
  // One pasted file in the middle of a channel must not push out everything else.
  const most = Math.floor(characters / 3);
  const question = /** @type {Entry} */ (entries.at(-1));
  const all = entries.map(entry => (entry === question ? entry : { ...entry, text: shorten(entry.text, most) }));
  const target = question.replyTo ? all.find(({ id }) => id === question.replyTo) : undefined;
  const kept = new Set(target ? [question, target] : [question]);
  let left = characters - [...kept].reduce((sum, entry) => sum + cost(entry), 0);
  for (const entry of all.toReversed()) {
    if (kept.has(entry)) continue;
    left -= cost(entry);
    if (left < 0) break;
    kept.add(entry);
  }
  return all.filter(entry => kept.has(entry));
}

/** The attachments in the order in which they matter: of the question, of what it replies to, then the newest. @param {Entry[]} entries */
export function attachmentsOf(entries) {
  const question = entries.at(-1);
  const target = question?.replyTo ? entries.find(({ id }) => id === question.replyTo) : undefined;
  const others = entries.filter(entry => entry !== question && entry !== target).reverse();
  return [question, target, ...others].flatMap(entry => (entry && entry.kind !== "self" ? entry.attachments ?? [] : []));
}

/**
 * @param {Entry[]} entries Oldest first, the question last.
 * @param {object} options
 * @param {string} options.timeZone
 * @param {number} options.now
 * @param {boolean} options.earlier Whether there are older messages than these.
 * @param {Map<import("./files.js").Attachment, import("./files.js").Shown>} options.shown
 * @returns {import("./providers/provider.js").Turn[]}
 */
export function turnsOf(entries, { timeZone, now, earlier, shown }) {
  /** @type {import("./providers/provider.js").Turn[]} */
  const turns = [];
  /** @param {"user" | "assistant"} role @param {import("./providers/provider.js").Part} part @param {string} [between] */
  const add = (role, part, between = "\n") => {
    if (turns.at(-1)?.role !== role) turns.push({ role, parts: [] });
    const { parts } = /** @type {import("./providers/provider.js").Turn} */ (turns.at(-1));
    const last = parts.at(-1);
    if (part.kind === "text" && last?.kind === "text") last.text += between + part.text;
    else parts.push(part);
  };
  /** @param {string} text */
  const line = text => add("user", { kind: "text", text });

  let day = "";
  let before = 0;
  for (const entry of entries) {
    const when = local(entry.at, timeZone);
    if (when.day !== day) line(`--- ${when.day}${day === "" && earlier ? ", older messages are left out" : ""} ---`);
    else if (entry.at - before >= hour) {
      const hours = Math.floor((entry.at - before) / hour);
      line(`--- ${hours === 1 ? "1 hour" : `${hours} hours`} later ---`);
    }
    day = when.day;
    before = entry.at;

    if (entry.kind === "self") {
      if (entry.text.trim() !== "") add("assistant", { kind: "text", text: entry.text.trim() }, "\n\n");
      continue;
    }
    line(`[${when.time}${entry.edited ? ", edited" : ""}] ${author(entry)}${reply(entry)}: ${indented(entry.text.trim())}`.trimEnd());
    for (const attachment of entry.attachments ?? []) {
      const found = shown.get(attachment);
      line(`${indent}(${describe(attachment, found)})`);
      if (found?.part) add("user", found.part);
      if (found?.text !== undefined) line(`${indent}${indented(found.text)}`);
    }
  }
  const question = /** @type {Entry} */ (entries.at(-1));
  const { day: today, time } = local(now, timeZone);
  line(`(It is ${today}, ${time}, time zone ${timeZone}. Answer the last message, the one of ${nameOf(question)}.)`);
  return turns;

  /** @param {Entry} entry */
  function reply({ replyTo }) {
    if (!replyTo) return "";
    const target = entries.find(({ id }) => id === replyTo);
    if (!target) return ", in reply to an older message";
    const words = shorten(clean(target.text).replace(/[“”]/g, "'"), 60);
    return `, in reply to ${target.kind === "self" ? "you" : nameOf(target)} at ${local(target.at, timeZone).time}${words === "" ? "" : ` (“${words}”)`}`;
  }
}

/** @param {import("./files.js").Attachment} attachment @param {import("./files.js").Shown} [shown] */
function describe(attachment, shown) {
  const { name, width, height } = attachment;
  const what = { picture: "picture", pdf: "PDF", audio: "audio", video: "video", text: "text file", file: "file" }[kindOf(attachment)];
  const measure = width && height ? `${width}×${height}` : size(attachment.size);
  const fate = shown?.part ? "it follows" : shown?.text !== undefined ? "its text follows" : "not shown to you";
  return `${what} “${shorten(clean(name).replace(/[“”]/g, "'"), 80)}”, ${measure}, ${fate}`;
}

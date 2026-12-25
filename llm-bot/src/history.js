// The channel itself. Stellarr 0.8.1 and later let a bot with the permission `history.read` read the recent messages
// while it answers somebody (the feature `conversations`), and the SDK hands the bot two functions for it.
import { Declined } from "./declined.js";

/**
 * The shapes are written down here because the SDK describes them only from 0.7.0 on.
 * @typedef {object} ChannelMessage
 * @property {string} id
 * @property {{ id: string, kind: "member" | "bot" | "self" | "webhook", name: string, handle: string | null }} author
 * @property {string} text
 * @property {string} createdAt
 * @property {string | null} editedAt
 * @property {string | null} replyTo
 * @property {import("./files.js").Attachment[]} attachments
 *
 * @typedef {object} Page
 * @property {ChannelMessage[]} messages Oldest first. With a call, the calling message is the last one.
 * @property {boolean} [more]
 * @property {ChannelMessage | null} [repliedTo] What the calling message replies to, however old it is.
 * @property {{ name: string }} [channel]
 * @property {{ name: string }} [server]
 *
 * @typedef {object} Reader
 * @property {(options: { limit: number }) => Promise<Page>} history
 * @property {import("./files.js").Read} attachment
 */

/** Whether reading failed because the bot may not or the instance is older, which is no fault. @param {unknown} error */
const mayNot = error => ["not_permitted", "unsupported"].includes(/** @type {{ code?: string }} */ (error)?.code ?? "");

/** @param {ChannelMessage} message @returns {import("./transcript.js").Entry} */
const entryOf = ({ id, author, text, createdAt, editedAt, replyTo, attachments }) => ({
  id, text, kind: author.kind, name: author.name, handle: author.handle, at: Date.parse(createdAt), edited: Boolean(editedAt), replyTo, attachments: attachments ?? []
});

/**
 * The recent messages of the channel, or null when the bot may not read them.
 * @param {Partial<Reader>} context A call, or what a command's handler gets.
 * @param {object} options
 * @param {import("./config.js").Config} options.config
 * @param {number} options.since The time of the last /ask-reset.
 * @param {import("./log.js").Log} options.log
 * @param {{ actor: string, question: string, now: number }} [options.asked] A question that is not in the channel, because /ask brought it.
 * @returns {Promise<import("./answerer.js").Conversation | null>}
 */
export async function readChannel(context, { config: { history, texts }, since, log, asked }) {
  if (typeof context.history !== "function") return null;
  let page;
  try { page = await context.history({ limit: history.messages }); }
  catch (error) {
    if (mayNot(error)) return null;
    log.warn("The channel could not be read", error);
    throw new Declined(texts.noChannel);
  }
  // "The answer follows" is no part of the conversation once it has followed.
  const all = page.messages.filter(({ author, text }) => author.kind !== "self" || !text.endsWith(texts.later)).map(entryOf);
  // The message that called stays, and so does the one it replies to, whenever they were written.
  const calling = asked ? undefined : all.at(-1);
  const target = page.repliedTo ? entryOf(page.repliedTo) : undefined;
  const entries = all.filter(entry => entry.at >= since || entry === calling || entry.id === target?.id);
  if (target && !entries.some(({ id }) => id === target.id)) entries.unshift(target);
  if (asked) {
    const author = page.messages.findLast(message => message.author.id === asked.actor)?.author;
    entries.push({ id: "", kind: "member", name: author?.name ?? "A member", handle: author?.handle ?? null, text: asked.question, at: asked.now });
  }
  return {
    entries, source: "history", earlier: page.more === true || entries.length < all.length,
    place: page.channel && page.server ? { channel: page.channel.name, server: page.server.name } : undefined,
    read: async (file, options) => {
      if (typeof context.attachment !== "function") throw new Error("the SDK gives no way to read it");
      return context.attachment(file, options);
    }
  };
}

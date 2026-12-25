// The channel itself, for Stellarr 0.8.1 and later, which lets a bot read it while it answers (the feature `conversations`).

/**
 * What the SDK hands over with a call, and with a command when the bot has `history.read`. Written down here because
 * the SDK describes it only from 0.7.0 on.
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
 *
 * @typedef {object} Reader
 * @property {(options: { limit: number }) => Promise<Page>} history
 * @property {import("./files.js").Read} attachment
 */

/** The most messages that Stellarr gives at once. */
const mostAtOnce = 100;

/** @param {ChannelMessage} message @returns {import("./transcript.js").Entry} */
const entryOf = ({ id, author, text, createdAt, editedAt, replyTo, attachments }) => ({
  id, text, kind: author.kind, name: author.name, handle: author.handle, at: Date.parse(createdAt), edited: Boolean(editedAt), replyTo, attachments: attachments ?? []
});

/**
 * @param {Reader} reader
 * @param {{ messages: number, since: number, asked?: { actor: string, question: string, now: number } }} options
 *   `since`: the time of the last /ask-reset. `asked`: a question that is not in the channel, because /ask brought it.
 * @returns {Promise<import("./answerer.js").Conversation>}
 */
export async function channel(reader, { messages, since, asked }) {
  const page = await reader.history({ limit: Math.min(messages, mostAtOnce) });
  const all = page.messages.map(entryOf);
  // The calling message stays, whenever it was written.
  const entries = all.filter((entry, index) => entry.at >= since || (!asked && index === all.length - 1));
  if (asked) {
    const author = page.messages.findLast(message => message.author.id === asked.actor)?.author;
    entries.push({ id: "", kind: "member", name: author?.name ?? "A member", handle: author?.handle ?? null, text: asked.question, at: asked.now });
  }
  return { entries, earlier: page.more === true || entries.length < all.length, source: "history", read: (file, options) => reader.attachment(file, options) };
}

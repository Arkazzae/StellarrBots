// A channel as Stellarr 0.8.1 shows it to a bot that was called, with the functions the SDK makes of it. The test
// instance of the SDK learns this with 0.7.0; until then this stands in, after the contract between the two.
import { randomUUID } from "node:crypto";

export class ReadError extends Error {
  constructor(code) { super(code); this.name = "ReadError"; this.code = code; }
}

export class FakeChannel {
  /** @param {{ readsHistory?: boolean, supported?: boolean }} [options] */
  constructor({ readsHistory = true, supported = true } = {}) {
    this.readsHistory = readsHistory;
    this.supported = supported;
    this.messages = [];
    this.files = new Map();
    /** What was read: `history` and the ids of files, with "?preview=1" where the smaller picture was asked for. */
    this.reads = [];
    this.installationId = randomUUID();
    this.channelId = randomUUID();
  }

  /** Posts a message. `files`: `{ name, type, bytes, preview, width, height }`. */
  say(author, text, { at = Date.now(), replyTo = null, files = [], edited = false } = {}) {
    const attachments = files.map(({ name, type, bytes, preview, width = null, height = null, size = bytes.length }) => {
      const id = randomUUID();
      this.files.set(id, { type, bytes, preview });
      return { id, name, type, size, width, height };
    });
    const message = {
      id: randomUUID(), author: { id: author.handle ?? author.name, kind: "member", handle: null, ...author }, text,
      createdAt: new Date(at).toISOString(), editedAt: edited ? new Date(at).toISOString() : null, replyTo: replyTo?.id ?? null, attachments
    };
    this.messages.push(message);
    return message;
  }

  /** What a handler gets. Without `message` it is a command of `actor`. */
  context({ message = null, actor = message?.author.id, ttlMs = 300_000, ...more } = {}) {
    const end = message ? this.messages.indexOf(message) + 1 : this.messages.length;
    const repliedTo = message?.replyTo ? this.messages.find(({ id }) => id === message.replyTo) ?? null : null;
    const mayRead = () => {
      if (!this.supported) throw new ReadError("unsupported");
      if (!this.readsHistory && !message) throw new ReadError("not_permitted");
    };
    return {
      interactionId: randomUUID(), installationId: this.installationId, serverId: "s2", channelId: this.channelId, actorId: actor, manifestVersion: "1.1.0",
      expiresAt: new Date(Date.now() + ttlMs).toISOString(), ttlMs, ...message ? { messageId: message.id, trigger: message.replyTo ? "reply" : "mention" } : {},
      signal: new AbortController().signal,
      history: async ({ limit = 50 } = {}) => {
        mayRead();
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ReadError("bad_request");
        this.reads.push("history");
        const all = this.messages.slice(0, end);
        const messages = this.readsHistory ? all.slice(-limit) : [repliedTo, message].filter(Boolean);
        return structuredClone({ messages, more: this.readsHistory && all.length > limit, repliedTo, channel: { name: "general" }, server: { name: "Example" } });
      },
      attachment: async (file, { preview = false } = {}) => {
        mayRead();
        const { type, bytes, preview: smaller } = this.files.get(file.id);
        this.reads.push(`${file.name}${preview ? "?preview=1" : ""}`);
        return preview && smaller ? { bytes: smaller, type: "image/webp" } : { bytes, type };
      },
      ...more
    };
  }
}

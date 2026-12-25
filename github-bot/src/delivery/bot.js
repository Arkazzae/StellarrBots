// Delivery over the bot's own connection, with `bot.send`: the usual way. It needs the permission `messages.send`
// in the manifest, Stellarr 0.8.0 or later, and a channel that the owner of the server chose for the bot.
import { SendError } from "@stellarr/sdk/bots";
import { minute, second } from "../time.js";

/** What a person has to change before sending can work, by the code of the `SendError`. */
const blocked = /** @type {Record<string, string>} */ ({
  unknown_installation: "the bot is no longer installed on that server",
  not_permitted: "the version of the bot that the server's owner accepted may not post messages of its own",
  channel_not_allowed: "the server's owner has not chosen this channel for the bot's own messages",
  unsupported: "this Stellarr instance is older than 0.8.0 and takes no messages from bots; use the webhook",
  closed: "Stellarr refuses the bot's credential, or another program uses the same one"
});

/**
 * @param {object} options
 * @param {() => import("@stellarr/sdk/bots").Bot | null} options.bot Gives null until the first connection is there.
 * @param {string | null} options.channel The channel to post in. It has to be named, because the owner of any server
 *   on the instance can install the bot and offer it a channel, also as the first or the only one.
 * @returns {import("../outbox.js").Delivery}
 */
export function botDelivery({ bot, channel }) {
  return {
    async post({ text, key }) {
      const sender = bot();
      if (!sender) return { result: "retry", why: "the bot is not connected to Stellarr yet" };
      // An older instance lists no channels, which must not be taken for an owner who chose none.
      if (sender.state === "ready" && !sender.features.includes("messages.send")) return { result: "blocked", why: blocked.unsupported };
      const place = sender.destinations.find(({ channelId }) => channelId === channel);
      if (!place) {
        const chosen = sender.destinations.map(({ channelId }) => channelId).join(", ");
        if (!chosen) return { result: "blocked", why: "no server's owner has chosen a channel for the bot's own messages" };
        const wrong = channel === null ? "botChannel is not set. It has to be your channel, and these are" : "botChannel is not one of those";
        return { result: "blocked", why: `${wrong} chosen for the bot's own messages: ${chosen}` };
      }
      try {
        await sender.send({ ...place, text, key, timeoutMs: 30 * second });
        return { result: "delivered" };
      } catch (error) {
        if (!(error instanceof SendError)) throw error;
        const { code, retryAfterMs } = error;
        if (code === "rate_limited") return { result: "retry", why: "the bot has posted as much as it may for now", afterMs: retryAfterMs ?? minute };
        if (code === "invalid_message" || code === "conflict") return { result: "refused", why: `Stellarr refused the text (${code})` };
        if (Object.hasOwn(blocked, code)) return { result: "blocked", why: blocked[code] };
        // `timeout`, or a code from a later instance: the message may be there, and the same key settles it.
        return { result: "retry", why: `no receipt from Stellarr (${code})` };
      }
    }
  };
}

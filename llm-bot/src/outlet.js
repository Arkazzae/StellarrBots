// Messages of the bot's own, with `bot.send`: the way for an answer that comes too late for a command or is too long for
// one message. It needs the permission `messages.send` and a channel that the server's owner chose for the bot.
import { SendError } from "@stellarr/sdk/bots";
import { minute } from "./time.js";

/** @typedef {{ installationId: string, channelId: string }} Place */

export class Outlet {
  /** @param {{ bot: () => import("@stellarr/sdk/bots").Bot | null, log: import("./log.js").Log }} options `bot` gives null until the first connection is there. */
  constructor({ bot, log }) {
    this.bot = bot;
    this.log = log;
  }

  /** Whether the bot may post in this channel. @param {Place} place */
  open({ installationId, channelId }) {
    const bot = this.bot();
    return bot !== null && bot.features.includes("messages.send")
      && bot.destinations.some(place => place.installationId === installationId && place.channelId === channelId);
  }

  /**
   * Posts the parts of an answer in order. The keys come from the question, so a part that is sent again after a lost
   * connection is still one message.
   * @param {Place} place
   * @param {string} interactionId
   * @param {string[]} parts
   */
  async post({ installationId, channelId }, interactionId, parts) {
    for (const [index, text] of parts.entries()) {
      try { await this.bot()?.send({ installationId, channelId, text, key: `${interactionId}.${index}`.slice(-64), timeoutMs: 3 * minute }); }
      catch (error) {
        if (!(error instanceof SendError)) throw error;
        this.log.warn(`Part ${index + 1} of ${parts.length} of an answer could not be posted`, error);
        return;
      }
    }
  }
}

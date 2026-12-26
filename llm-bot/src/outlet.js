// The way of an answer into the channel: the first part answers the command or the call, and what does not fit or comes
// too late follows as messages of the bot's own, with `bot.send`. Those need the permission `messages.send` and a
// channel that the server's owner chose for them.
import { SendError } from "@stellarr/sdk/bots";
import { split } from "./formatting.js";
import { minute, second, sleep } from "./time.js";

/** The most characters of an answer to a command, and of a message of the bot's own. */
export const messageUnits = 2000;

/** The reply and the messages after it travel separately. This keeps them in order. */
const headStart = second / 2;

/** @typedef {{ installationId: string, channelId: string, interactionId: string }} Place */

export class Outlet {
  /**
   * @param {object} options
   * @param {() => import("@stellarr/sdk/bots").Bot | null} options.bot Gives null until the first connection is there.
   * @param {import("./config.js").Config} options.config
   * @param {import("./jobs.js").Jobs} options.jobs
   * @param {import("./log.js").Log} options.log
   */
  constructor({ bot, config, jobs, log }) {
    this.bot = bot;
    this.note = `\n*${config.texts.onlyOne}*`;
    this.jobs = jobs;
    this.log = log;
  }

  /** Whether the bot may post messages of its own in this channel. @param {Place} place */
  open({ installationId, channelId }) {
    const bot = this.bot();
    return !channelId.startsWith("direct:") && bot !== null && bot.features.includes("messages.send")
      && bot.destinations.some(place => place.installationId === installationId && place.channelId === channelId);
  }

  /**
   * The text to answer with. What goes beyond `most` characters is posted right after it.
   * @param {Place} place
   * @param {string} text
   * @param {number} most
   */
  reply(place, text, most) {
    const [first, ...others] = split(text, most, messageUnits);
    if (others.length === 0) return first;
    if (!this.open(place)) return split(text, most - this.note.length)[0] + this.note;
    this.jobs.add(sleep(headStart).then(() => this.#send(place, others)));
    return first;
  }

  /** Posts a text that comes too late for an answer. @param {Place} place @param {Promise<string>} text */
  later(place, text) { this.jobs.add(text.then(found => this.#send(place, split(found, messageUnits)))); }

  /**
   * The keys come from the question, so a part that is sent again after a lost connection is still one message.
   * @param {Place} place
   * @param {string[]} parts
   */
  async #send({ installationId, channelId, interactionId }, parts) {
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

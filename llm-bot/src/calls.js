// Somebody wrote @name or replied to the bot. Stellarr 0.8.1 and later pass that on, with five minutes for the answer.
import { decline } from "@stellarr/sdk/bots";
import { Declined } from "./declined.js";
import { readChannel } from "./history.js";

/** An answer to a message may be as long as a message of a member. */
const answerUnits = 20_000;

/** @param {import("./commands.js").Parts} parts */
export function createCall({ answerer, memory, outlet, config, jobs, log }) {
  return async (/** @type {import("@stellarr/sdk/bots").Call} */ call) => {
    const { installationId, actorId, signal } = call;
    const direct = call.channelId === null;
    if (direct && !call.conversationId) return decline();
    const channelId = call.channelId ?? `direct:${call.conversationId}`;
    try {
      const answer = await answerer.answer({
        installationId, channelId, actorId, signal: AbortSignal.any([signal, jobs.signal]),
        async conversation() {
          const read = await readChannel(call, { config, since: memory.since(`${installationId}:${channelId}`), log });
          if (!read?.entries.length) throw new Declined(config.texts.noChannel);
          return direct ? { ...read, source: "direct" } : read;
        }
      });
      return outlet.reply({ installationId, channelId, interactionId: call.interactionId }, answer, answerUnits);
    } catch (error) {
      // The message was deleted, or the time is over. Nobody waits any more.
      return signal.aborted ? decline() : decline(answerer.declineText(error));
    }
  };
}

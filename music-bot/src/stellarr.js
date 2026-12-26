// The one place that touches the voice part of @stellarr/sdk. The rest of the bot knows only what is written here:
// where a member sits, how to come there, and what a session can do.
//
// Playing and calls by name are new in Stellarr 0.8.1 and @stellarr/sdk 0.7.1.
import { connectBot, decline } from "@stellarr/sdk/bots";
import { Refusal } from "./refusal.js";
import { clean, shorten } from "./text.js";

/**
 * @typedef {import("@stellarr/sdk/bots").VoiceSession} VoiceSession
 * @typedef {import("@stellarr/sdk/bots").CommandContext | import("@stellarr/sdk/bots").Call} Call
 */

/** @type {Record<string, string>} */
const refusals = {
  not_in_voice: "Join a voice channel first, then call me from there.",
  not_permitted: "I may not play in this voice channel.",
  channel_full: "This voice channel is full.",
  busy: "Another bot is playing in this voice channel, or I am still in another one.",
  unavailable: "The voice channels do not work right now.",
  rate_limited: "I was called too often. Try again in a minute."
};

/** The voice channel a member calls from, or null. @param {Call} call */
export const voiceOf = call => call.voice?.channelId ?? null;

/** Comes to the member. @param {Call} call */
export async function join(call) {
  if (!call.joinVoice) throw new Refusal("This Stellarr does not let bots play yet.");
  try { return await call.joinVoice(); }
  catch (error) {
    const code = /** @type {{ code?: string }} */ (error)?.code;
    throw new Refusal(refusals[code ?? ""] ?? "I could not join the voice channel.", { cause: error });
  }
}

/** Why a session ended: "left", "kicked", "empty", "revoked", "replaced" or "error". @param {unknown} value */
export const reasonOf = value => String(/** @type {{ reason?: unknown }} */ (value)?.reason ?? value ?? "error");

/**
 * What a member wrote to the bot, and the member's name.
 * @param {import("@stellarr/sdk/bots").Call} call What the SDK hands to `onCall`.
 * @param {string} id The bot's id, which people write after the @.
 * @returns {Promise<{ text: string, name: string | null }>}
 */
export async function messageOf(call, id) {
  // The frame says only that somebody called. The message is read from the instance.
  await call.history({ limit: 1 });
  if (!call.message) return { text: "", name: null };
  const { text, author } = call.message;
  return { text: String(text).replace(new RegExp(`(^|\\s)@${id}(?![\\w-])[,:]?`, "gi"), " ").trim(), name: author?.name ?? null };
}

/** Said to the member alone, as plain text of at most 200 characters. @param {string} reason */
export const refuse = reason => decline(shorten(clean(reason), 200));

export const connect = connectBot;

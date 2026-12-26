// The way of a sound through the bot without Stellarr: for `--render`, and for the look at ffmpeg when the bot starts.
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Sound, channels, sampleRate } from "./sound/decode.js";
import { Encoder } from "./sound/encode.js";
import { Gain } from "./sound/gain.js";

/**
 * Writes a track as Ogg Opus, exactly as the bot would play it, and resolves with its length in seconds.
 * @param {import("./sound/decode.js").Input} input
 * @param {string} file
 * @param {{ config: import("./config.js").Config, seconds?: number }} options `seconds`: the most to write, for a station.
 */
export async function render(input, file, { config, seconds = config.limits.minutes * 60 }) {
  const sound = new Sound(input, { loudness: config.loudness, maxSeconds: seconds });
  const gain = new Gain(config.volume);
  let written = 0;
  async function* samples() {
    for await (const block of sound.samples()) {
      gain.apply(block);
      written += block.length / channels / sampleRate;
      yield block;
    }
  }
  const encoder = new Encoder(samples(), { bitrate: config.bitrate });
  try {
    await Promise.all([pipeline(encoder.sound, createWriteStream(file)), encoder.finish()]);
    return written;
  } finally { await Promise.all([sound.close(), encoder.stop()]); }
}

/** Encodes a tenth of a second of silence. Fails when ffmpeg is missing or cannot make Opus. */
export async function selfTest() {
  async function* silence() { yield new Float32Array(sampleRate / 10 * channels); }
  const encoder = new Encoder(silence(), { bitrate: 128 });
  let size = 0;
  try {
    for await (const part of encoder.sound) size += part.length;
    await encoder.finish();
  } finally { await encoder.stop(); }
  if (size === 0) throw new Error("ffmpeg made no sound");
}

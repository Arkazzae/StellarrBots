// Samples in, Ogg Opus out: what Stellarr takes from a bot. One ffmpeg for as long as the bot plays without a break,
// so one track follows the other without a gap.
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { Program } from "../programs.js";
import { channels, sampleRate } from "./decode.js";

export class Encoder {
  /**
   * @param {AsyncIterable<Float32Array>} samples
   * @param {{ bitrate: number }} options In kbit/s.
   */
  constructor(samples, { bitrate }) {
    this.program = new Program("ffmpeg", [
      "-hide_banner", "-nostats", "-nostdin", "-loglevel", "error", "-threads", "1", "-filter_threads", "1",
      // Nothing has to be found out about the input, so nothing is held back to look at.
      "-probesize", "32", "-analyzeduration", "0", "-protocol_whitelist", "pipe",
      "-f", "f32le", "-ar", String(sampleRate), "-ac", String(channels), "-i", "pipe:0",
      // A volume over 100% can go past full scale. The limiter rounds that off instead of cutting it.
      "-af", "alimiter=limit=0.95:level=disabled",
      "-c:a", "libopus", "-b:a", `${bitrate}k`, "-vbr", "constrained", "-application", "audio", "-frame_duration", "20",
      // Every packet leaves at once, in a page of its own.
      "-page_duration", "20000", "-flush_packets", "1", "-f", "ogg", "pipe:1"
    ], { memory: 512, cpu: 24 * 60 * 60 });
    /** Ogg Opus with packets of 20 ms. */
    this.sound = this.program.stdout;
    /** Resolves when all samples are in, and rejects when the samples or ffmpeg break. */
    this.fed = pipeline(Readable.from(bytes(samples), { objectMode: false }), this.program.stdin);
    this.fed.catch(() => {});
  }

  /** Waits for the end of ffmpeg and throws if it did not end well. */
  async finish() {
    await this.fed;
    const fault = await this.program.ended;
    if (fault) throw fault;
  }

  stop() { return this.program.stop(); }
}

/** @param {AsyncIterable<Float32Array>} samples */
async function* bytes(samples) {
  for await (const block of samples) yield Buffer.from(block.buffer, block.byteOffset, block.byteLength);
}

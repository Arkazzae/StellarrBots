// Any sound file or stream in, samples out: 48 kHz, stereo, 32-bit float. One ffmpeg for each track.
//
// The input comes from strangers. ffmpeg gets it on standard input and may open nothing else: no network, no other
// file, only the formats and codecs below. A playlist that names /etc/passwd is just an unknown format to it.
import { PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Program, run } from "../programs.js";
import { Refusal } from "../refusal.js";
import { inTime } from "../streams.js";

export const sampleRate = 48_000;
export const channels = 2;
export const sampleBytes = 4;

const formats = "aac,aiff,flac,matroska,mov,mp3,mpegts,ogg,wav";
const codecs = "aac,aac_latm,alac,flac,mp3,mp3float,opus,vorbis,pcm_f32le,pcm_s16be,pcm_s16le,pcm_s24be,pcm_s24le,pcm_s32le,pcm_u8";

/**
 * This much of a track is fetched ahead, whatever the speed of playing. Most tracks fit whole, so the connection is
 * closed after seconds and does not have to survive a long pause.
 */
const fetchedAhead = 16 * 1024 * 1024;

const memory = 512;

/**
 * Where the sound is: a stream of bytes, or a file of the operator's own library.
 * @typedef {import("node:stream").Readable | { file: string }} Input
 */

/** @param {Input} input @returns {string[]} */
const from = input => "file" in input
  ? ["-protocol_whitelist", "file", "-format_whitelist", formats, "-codec_whitelist", codecs, "-i", `file:${input.file}`]
  : ["-protocol_whitelist", "pipe", "-format_whitelist", formats, "-codec_whitelist", codecs, "-i", "pipe:0"];

export class Sound {
  /** What went wrong on the way to ffmpeg. @type {unknown} */
  #broken = null;

  /**
   * @param {Input} input
   * @param {{ loudness: number | null, maxSeconds: number }} options
   *   `loudness`: the loudness in LUFS that every track is brought to, or null to leave each as it is.
   */
  constructor(input, { loudness, maxSeconds }) {
    this.input = input;
    /** Whether everything has been fetched, which means that the end is near. */
    this.fetched = "file" in input;
    // loudnorm works at 192 kHz inside, so the rate is set after it.
    const filters = [...(loudness === null ? [] : [`loudnorm=I=${loudness}:TP=-1.5:LRA=11`]), `aresample=${sampleRate}`];
    this.program = new Program("ffmpeg", [
      "-hide_banner", "-nostats", "-nostdin", "-loglevel", "error", "-threads", "1", "-filter_threads", "1", ...from(input),
      "-map", "0:a:0", "-af", filters.join(","), "-t", String(maxSeconds), "-ac", String(channels), "-f", "f32le", "pipe:1"
    ], { memory, cpu: 60 + maxSeconds / 4 });
    if ("file" in input) this.program.stdin.end();
    else {
      const ahead = new PassThrough({ highWaterMark: fetchedAhead });
      ahead.once("end", () => { this.fetched = true; });
      pipeline(input, ahead, this.program.stdin).catch(error => {
        // ffmpeg closing its side first is no fault of the input: it has had enough, or says itself what is wrong.
        if (!["EPIPE", "ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_DESTROYED"].includes(error.code)) this.#broken = error;
      });
    }
  }

  /**
   * The samples of the track in blocks of at most 20 ms, both channels in turns, as fast as they are asked for.
   * Ends early with an error when the track breaks off, and with a Refusal when there is no sound at all.
   * @returns {AsyncGenerator<Float32Array, void, undefined>}
   */
  async *samples() {
    const whole = sampleRate / 50 * channels * sampleBytes;
    let left = Buffer.alloc(0);
    let any = false;
    const late = () => new Error(any ? "no more sound came for 30 seconds" : "no sound came for 45 seconds");
    for await (const part of inTime(this.program.stdout, { first: 45, next: 30, late })) {
      any = true;
      let rest = left.length ? Buffer.concat([left, part]) : part;
      for (; rest.length >= whole; rest = rest.subarray(whole)) yield floats(rest.subarray(0, whole));
      left = Buffer.from(rest);
    }
    const last = left.length - left.length % (channels * sampleBytes);
    if (last > 0) yield floats(left.subarray(0, last));
    const fault = await this.program.ended;
    if (this.#broken) throw this.#broken;
    if (!any) throw new Refusal("There is no sound in it that I can read.", { cause: fault });
    if (fault) throw fault;
  }

  /** Ends ffmpeg and whatever feeds it, and resolves when ffmpeg is gone. */
  async close() {
    if (!("file" in this.input)) this.input.destroy();
    await this.program.stop();
  }
}

/** A copy that lies where a Float32Array may lie. @param {Buffer} bytes */
function floats(bytes) {
  const block = new Float32Array(bytes.length / sampleBytes);
  new Uint8Array(block.buffer).set(bytes);
  return block;
}

/**
 * What a file says about itself, read from its beginning.
 * @param {AsyncIterable<Uint8Array> | { file: string }} input
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ title: string | null, artist: string | null, album: string | null, seconds: number | null, bitRate: number | null }>}
 */
export async function describe(input, { signal } = {}) {
  const file = "file" in input;
  const text = await run("ffprobe", [
    "-hide_banner", "-loglevel", "error", ...from(/** @type {Input} */ (input)),
    "-show_entries", "format=duration:format_tags:stream=codec_type,codec_name,duration,bit_rate:stream_tags", "-of", "json"
  ], { memory, cpu: 10, seconds: 15, bytes: 1024 * 1024, signal, ...(file ? {} : { input: /** @type {AsyncIterable<Uint8Array>} */ (input) }) });
  const { format = {}, streams = [] } = JSON.parse(text);
  const sound = streams.find((/** @type {any} */ stream) => stream.codec_type === "audio");
  if (!sound) throw new Refusal("There is no sound in it that I can read.");
  /** Ogg keeps its tags with the stream, the others with the file, and each in letters of its own size. */
  const tags = Object.fromEntries([...Object.entries(sound.tags ?? {}), ...Object.entries(format.tags ?? {})]
    .map(([name, value]) => [name.toLowerCase(), String(value).trim() || null]));
  const number = (/** @type {unknown} */ value) => (Number(value) > 0 ? Number(value) : null);
  return {
    title: tags.title ?? null, artist: tags.artist ?? tags.album_artist ?? null, album: tags.album ?? null,
    seconds: number(format.duration) ?? number(sound.duration),
    // Only an MP3's says something about its length. In the others it is a guess or left out.
    bitRate: sound.codec_name === "mp3" ? number(sound.bit_rate) : null
  };
}

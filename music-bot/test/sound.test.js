// From a file to Ogg Opus: the formats, the length, the loudness, and files that somebody made to do harm.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { parseConfig } from "../src/config.js";
import { countRunning } from "../src/programs.js";
import { render } from "../src/render.js";
import { describe, Sound } from "../src/sound/decode.js";
import { Encoder } from "../src/sound/encode.js";
import { duration, listen, readOgg, sequence } from "./helpers/ogg.js";
import { temporary, tone } from "./helpers/tones.js";

const config = (more = {}) => parseConfig(more);

for (const ending of ["mp3", "flac", "wav", "aiff", "ogg", "oga", "webm", "m4a"]) {
  test(`${ending} becomes Ogg Opus in packets of 20 ms, as long as it was`, async t => {
    const folder = await temporary(t);
    const from = tone(folder, `tone.${ending}`, { hz: 440, seconds: 3 });
    const to = join(folder, "out.ogg");
    const written = await render(createReadStream(from), to, { config: config() });
    const bytes = await readFile(to);
    const { packets, channels, seconds } = readOgg(bytes);
    assert.equal(channels, 2);
    assert.ok(packets.every(packet => duration(packet) === 20 && (packet[0] & 3) === 0 && packet.length <= 1275), "one frame of 20 ms in each packet");
    // Up to a tenth of a second of padding belongs to the formats themselves.
    assert.ok(Math.abs(seconds - 3) < 0.1 && Math.abs(written - 3) < 0.1, `${seconds} s, ${written} s`);
    assert.deepEqual(new Set(listen(bytes, [440, 880]).slice(2, 28).map(({ tone }) => tone)), new Set([440]));
    assert.equal(countRunning(), 0);
  });
}

test("quiet and loud files come out about equally loud, unless that is switched off", async t => {
  const folder = await temporary(t);
  const level = async (name, volume, options) => {
    const from = tone(folder, name, { seconds: 8, level: volume });
    await render({ file: from }, join(folder, "out.ogg"), { config: config(options) });
    const heard = listen(await readFile(join(folder, "out.ogg")), [440]).slice(50, 75);
    return 20 * Math.log10(heard.reduce((sum, part) => sum + part.level, 0) / heard.length);
  };
  const difference = Math.abs(await level("quiet.flac", 0.03) - await level("loud.flac", 0.6));
  assert.ok(difference < 2, `${difference} dB apart`);
  const before = Math.abs(await level("quiet.flac", 0.03, { loudness: false }) - await level("loud.flac", 0.6, { loudness: false }));
  assert.ok(before > 24, `${before} dB apart`);
});

test("one encoder takes two tracks without a gap", async t => {
  const folder = await temporary(t);
  const files = [tone(folder, "a.flac", { hz: 440, seconds: 1.5 }), tone(folder, "b.wav", { hz: 660, seconds: 1.5 })];
  async function* both() {
    for (const file of files) yield* new Sound({ file }, { loudness: null, maxSeconds: 60 }).samples();
  }
  const encoder = new Encoder(both(), { bitrate: 96 });
  const bytes = Buffer.concat(await encoder.sound.toArray());
  await encoder.finish();
  assert.ok(Math.abs(readOgg(bytes).seconds - 3) < 0.03);
  assert.deepEqual(sequence(listen(bytes, [440, 660])), [[440, 1.5], [660, 1.5]]);
});

test("a track is cut at the longest time that is allowed", async t => {
  const folder = await temporary(t);
  const sound = new Sound({ file: tone(folder, "long.mp3", { seconds: 5 }) }, { loudness: null, maxSeconds: 2 });
  let samples = 0;
  for await (const block of sound.samples()) samples += block.length / 2;
  assert.equal(samples, 96_000);
});

test("a file says its title, artist and length", async t => {
  const folder = await temporary(t);
  const tags = { title: "Tön ł", artist: "Example Band", album: "First" };
  for (const ending of ["mp3", "flac", "ogg", "m4a"]) {
    const about = await describe({ file: tone(folder, `t.${ending}`, { seconds: 3, tags }) });
    assert.deepEqual([about.title, about.artist, about.album, Math.round(about.seconds)], ["Tön ł", "Example Band", "First", 3], ending);
  }
});

test("a picture in the file does no harm", async t => {
  const folder = await temporary(t);
  const [plain, from] = [tone(folder, "plain.mp3"), join(folder, "cover.mp3")];
  for (const args of [
    ["-f", "lavfi", "-i", "testsrc=size=600x600:duration=0.04", "-frames:v", "1", join(folder, "cover.png")],
    ["-i", plain, "-i", join(folder, "cover.png"), "-map", "0:a", "-map", "1:v", "-c", "copy", "-disposition:v", "attached_pic", from]
  ]) assert.equal(spawnSync("ffmpeg", ["-v", "error", ...args]).status, 0);
  const written = await render(createReadStream(from), join(folder, "out.ogg"), { config: config() });
  assert.ok(Math.abs(written - 2) < 0.1, `${written} s`);
});

/** Everything that comes out of these has to be a refusal, and no program may be left behind. */
test("what is no sound is refused, whatever it tries", async t => {
  const folder = await temporary(t);
  const secret = join(folder, "secret.wav");
  tone(folder, "secret.wav");
  const whole = await readFile(tone(folder, "tone.ogg"));
  const attempts = {
    nothing: "",
    "a web page": "<!doctype html><title>Hello</title>",
    "random bytes": Buffer.from(Array.from({ length: 200_000 }, (_, at) => (at * 2654435761 >>> 13) & 255)),
    "a list of files": `ffconcat version 1.0\nfile '${secret}'\n`,
    "a playlist with a file": `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nfile://${secret}\n#EXT-X-ENDLIST\n`,
    "a description of a stream": `v=0\no=- 0 0 IN IP4 127.0.0.1\ns=x\nc=IN IP4 127.0.0.1\nt=0 0\nm=audio 5004 RTP/AVP 0\n`,
    "a picture": Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
    "the head of an Ogg file alone": whole.subarray(0, 60)
  };
  for (const [name, bytes] of Object.entries(attempts)) {
    const sound = new Sound(Readable.from([Buffer.from(bytes)], { objectMode: false }), { loudness: null, maxSeconds: 60 });
    await assert.rejects(async () => { for await (const block of sound.samples()) assert.ok(!block, "there is sound in it"); }, { name: "Refusal" }, name);
    await sound.close();
  }
  assert.equal(countRunning(), 0);
});

test("a damaged Ogg file plays as far as it can be read, and the output stays whole", async t => {
  const folder = await temporary(t);
  const bytes = await readFile(tone(folder, "tone.ogg", { seconds: 6 }));
  for (let at = bytes.length / 2 | 0; at < bytes.length / 2 + 3000; at++) bytes[at] ^= 0x5a;
  await writeFile(join(folder, "damaged.ogg"), bytes);
  const out = join(folder, "out.ogg");
  await render(createReadStream(join(folder, "damaged.ogg")), out, { config: config() });
  const { seconds, packets } = readOgg(await readFile(out));
  assert.ok(seconds > 2 && seconds < 6.2, `${seconds} s`);
  assert.ok(packets.every(packet => duration(packet) === 20));
});

test("a sound that is closed in the middle leaves nothing behind", async t => {
  const folder = await temporary(t);
  const input = createReadStream(tone(folder, "long.wav", { seconds: 60 }));
  const sound = new Sound(input, { loudness: -16, maxSeconds: 600 });
  const samples = sound.samples();
  assert.equal((await samples.next()).value?.length, 1920);
  const { pid } = sound.program.child;
  await sound.close();
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(countRunning(), 0);
  assert.ok(input.destroyed);
});

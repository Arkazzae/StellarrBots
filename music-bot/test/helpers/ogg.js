// Ogg Opus as RFC 3533 and RFC 7845 describe it, read strictly: anything a player might stumble over is an error here.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const table = Uint32Array.from({ length: 256 }, (_, at) => {
  let value = at << 24;
  for (let bit = 0; bit < 8; bit++) value = value & 0x80000000 ? (value << 1) ^ 0x04c11db7 : value << 1;
  return value >>> 0;
});

function checksum(page) {
  let sum = 0;
  for (let at = 0; at < page.length; at++) sum = ((sum << 8) ^ table[((sum >>> 24) ^ (at >= 22 && at < 26 ? 0 : page[at])) & 255]) >>> 0;
  return sum;
}

/** The length of an Opus packet in milliseconds, from its first byte. */
export function duration(packet) {
  const config = packet[0] >> 3;
  const frame = config < 12 ? [10, 20, 40, 60][config & 3] : config < 16 ? [10, 20][config & 1] : [2.5, 5, 10, 20][config & 3];
  const count = [1, 2, 2, packet[1] & 63][packet[0] & 3];
  return frame * count;
}

/** Takes bytes as they come and gives back whole packets of audio. */
export class OggOpusReader {
  constructor() {
    this.rest = Buffer.alloc(0);
    this.pages = 0;
    this.packets = 0;
    this.granule = 0n;
    this.ended = false;
    this.partial = [];
  }

  *push(bytes) {
    this.rest = Buffer.concat([this.rest, bytes]);
    for (;;) {
      if (this.rest.length < 27) return;
      assert.equal(this.rest.toString("latin1", 0, 4), "OggS", "a page begins with OggS");
      const segments = this.rest[26];
      const sizes = this.rest.subarray(27, 27 + segments);
      const length = 27 + segments + sizes.reduce((sum, size) => sum + size, 0);
      if (sizes.length < segments || this.rest.length < length) return;
      const page = this.rest.subarray(0, length);
      this.rest = this.rest.subarray(length);
      yield* this.page(page, sizes);
    }
  }

  *page(page, sizes) {
    assert.ok(!this.ended, "nothing comes after the last page");
    assert.equal(page.readUInt32LE(22), checksum(page), "the checksum of a page");
    assert.equal(page.readUInt32LE(18), this.pages++, "the pages are numbered without a gap");
    this.serial ??= page.readUInt32LE(14);
    assert.equal(page.readUInt32LE(14), this.serial, "one stream");
    this.ended = (page[5] & 4) !== 0;
    let at = 27 + sizes.length;
    for (const size of sizes) {
      this.partial.push(page.subarray(at, at + size));
      at += size;
      if (size === 255) continue;
      const packet = Buffer.concat(this.partial);
      this.partial = [];
      const number = this.packets++;
      if (number === 0) {
        assert.equal(packet.toString("latin1", 0, 8), "OpusHead");
        this.channels = packet[9];
        this.preskip = packet.readUInt16LE(10);
      } else if (number === 1) assert.equal(packet.toString("latin1", 0, 8), "OpusTags");
      else yield packet;
    }
    const granule = page.readBigInt64LE(6);
    assert.ok(granule >= this.granule, "the time does not go back");
    this.granule = granule;
  }

  /** In seconds, as a player shows it. */
  get seconds() { return (Number(this.granule) - this.preskip) / 48000; }
}

/** Checks a whole file and says what is in it. */
export function readOgg(bytes) {
  const reader = new OggOpusReader();
  const packets = [...reader.push(bytes)];
  assert.equal(reader.rest.length, 0, "the file ends with a whole page");
  assert.ok(reader.ended, "the last page says that it is the last");
  return { packets, channels: reader.channels, seconds: reader.seconds };
}

/** Packets as a file again, so that ffmpeg can say what is heard in them. */
export function writeOgg(packets) {
  let granule = 0n;
  const page = (packet, number, flags) => {
    const sizes = [...Array(Math.floor(packet.length / 255)).fill(255), packet.length % 255];
    const head = Buffer.alloc(27);
    head.write("OggS");
    head[5] = flags;
    head.writeBigInt64LE(granule, 6);
    head.writeUInt32LE(1, 14);
    head.writeUInt32LE(number, 18);
    head[26] = sizes.length;
    const whole = Buffer.concat([head, Buffer.from(sizes), packet]);
    whole.writeUInt32LE(checksum(whole), 22);
    return whole;
  };
  const head = Buffer.from("OpusHead\x01\x02\x00\x00\x80\xbb\x00\x00\x00\x00\x00", "latin1");
  const tags = Buffer.from("OpusTags\x04\x00\x00\x00test\x00\x00\x00\x00", "latin1");
  return Buffer.concat([page(head, 0, 2), page(tags, 1, 0), ...packets.map((packet, at) => {
    granule += 960n;
    return page(packet, at + 2, at === packets.length - 1 ? 4 : 0);
  })]);
}

const rate = 8000;

/** What is heard in an Ogg Opus file, for every tenth of a second: the loudest of the given tones and how loud it is, from 0 to 1. */
export function listen(bytes, tones) {
  const { stdout, status, stderr } = spawnSync("ffmpeg", ["-v", "error", "-i", "pipe:0", "-ac", "1", "-ar", String(rate), "-f", "f32le", "pipe:1"], { input: bytes, maxBuffer: 1 << 28 });
  assert.equal(status, 0, String(stderr));
  const samples = new Float32Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + stdout.length));
  const size = rate / 10;
  return Array.from({ length: Math.floor(samples.length / size) }, (_, part) => {
    const levels = tones.map(tone => {
      const [sine, cosine] = [0, 0].map((_, quarter) => {
        let sum = 0;
        for (let at = 0; at < size; at++) sum += samples[part * size + at] * Math.sin(2 * Math.PI * tone * at / rate + quarter * Math.PI / 2);
        return sum * 2 / size;
      });
      return Math.hypot(sine, cosine);
    });
    const level = Math.max(...levels);
    return { tone: level < 0.005 ? 0 : tones[levels.indexOf(level)], level };
  });
}

/** What is heard, as "440 440 0 660" shortened to [[440, 0.2], [0, 0.1], [660, 0.1]]: each tone and how long it lasts. */
export function sequence(heard) {
  const parts = [];
  for (const { tone } of heard) {
    if (parts.at(-1)?.[0] === tone) parts.at(-1)[1] += 0.1;
    else parts.push([tone, 0.1]);
  }
  // The change from one tone to the next falls into a tenth of a second, and may look like either.
  return parts.filter(([, seconds]) => seconds > 0.15).map(([tone, seconds]) => [tone, Math.round(seconds * 10) / 10]);
}

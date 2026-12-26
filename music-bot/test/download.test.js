// What a link may lead to. The servers are on 127.0.0.1, which the bot refuses unless a test names them as trusted.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isPublic } from "../src/net/guard.js";
import { Download } from "../src/net/download.js";
import { readHls } from "../src/net/hls.js";
import { countRunning } from "../src/programs.js";
import { render } from "../src/render.js";
import { parseConfig } from "../src/config.js";
import { Links } from "../src/sources/links.js";
import { addressIn, Sources } from "../src/sources/index.js";
import { temporary, tone } from "./helpers/tones.js";
import { web } from "./helpers/web.js";

const never = new AbortController().signal;
const refusal = words => error => {
  assert.equal(error.name, "Refusal", error.stack);
  assert.match(error.message, words);
  return true;
};

/** A name server of its own: every name leads where the test says. */
const names = table => (hostname, _options, callback) => {
  const found = table[hostname];
  if (found) callback(null, found.map(address => ({ address, family: address.includes(":") ? 6 : 4 })));
  else callback(Object.assign(new Error("not found"), { code: "ENOTFOUND" }), []);
};

const downloads = (trustedHosts = [], more = {}) => new Download({ trustedHosts, maxMegabytes: 1, ...more });
const all = async ({ body }) => Buffer.concat(await body.toArray());

test("private, local and reserved addresses are told from public ones", () => {
  for (const address of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:0:1::", "2001:db8::1", "ff02::1", "no address"])
    assert.equal(isPublic(address), false, address);
  for (const address of ["8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700::1", "2a00:1450::1"]) assert.equal(isPublic(address), true, address);
});

test("a link into the own network is refused, however it is written", async () => {
  const download = downloads([], { lookup: names({ "music.example.com": ["10.0.0.7"], "both.example.com": ["93.184.215.14", "127.0.0.1"], "six.example.com": ["::1"] }) });
  for (const link of ["https://127.0.0.1/a.mp3", "https://127.1/a.mp3", "https://2130706433/a.mp3", "https://0x7f.1/a.mp3", "https://[::1]/a.mp3", "https://[::ffff:7f00:1]/a.mp3",
    "https://169.254.169.254/latest/meta-data", "https://music.example.com/a.mp3", "https://both.example.com/a.mp3", "https://six.example.com/a.mp3"])
    await assert.rejects(download.open(link, { signal: never }), refusal(/private network/), link);
  for (const link of ["http://example.com/a.mp3", "http://127.0.0.1/a.mp3"]) await assert.rejects(download.open(link, { signal: never }), refusal(/https:\/\//), link);
  await assert.rejects(download.open("https://gone.example.com/a.mp3", { signal: never }), refusal(/cannot reach/));
});

test("only the web is an address, and words stay words", () => {
  for (const text of ["file:///etc/passwd", "ftp://example.com/a.mp3", "FILE:///etc/passwd", "gopher://example.com/"]) assert.throws(() => addressIn(text), refusal(/https/), text);
  assert.throws(() => addressIn("https://me:secret@example.com/a.mp3"), refusal(/password/));
  for (const text of ["concat:/etc/passwd|/etc/hosts", "--exec=id", "pipe:0", "Artist: Song", "a.b"]) assert.equal(addressIn(text), null, text);
  assert.equal(addressIn("<https://example.com/a.mp3>")?.href, "https://example.com/a.mp3");
  assert.equal(addressIn("youtu.be/abc")?.href, "https://youtu.be/abc");
  assert.equal(addressIn("spotify:track:0123456789abcdefghijkl")?.href, "https://open.spotify.com/track/0123456789abcdefghijkl");
});

test("every redirect is checked again, and there is an end to them", async t => {
  const inner = await web(t, { "/a.mp3": { type: "audio/mpeg", text: "secret" } });
  const outer = await web(t, {
    "/in": (_, response) => response.writeHead(302, { Location: `https://${inner.host}/a.mp3` }).end(),
    "/plain": (_, response) => response.writeHead(302, { Location: `${inner.url}/a.mp3` }).end(),
    "/file": (_, response) => response.writeHead(302, { Location: "file:///etc/passwd" }).end(),
    "/name": (_, response) => response.writeHead(302, { Location: "https://music.example.com/a.mp3" }).end(),
    "/round": (_, response) => response.writeHead(302, { Location: "/round" }).end(),
    "/on": (_, response) => response.writeHead(301, { Location: "/here" }).end(),
    "/here": { type: "audio/mpeg", text: "sound" }
  });
  const download = downloads([outer.host], { lookup: names({ "music.example.com": ["192.168.0.10"] }) });
  await assert.rejects(download.open(`${outer.url}/in`, { signal: never }), refusal(/private network/));
  await assert.rejects(download.open(`${outer.url}/plain`, { signal: never }), refusal(/https/));
  await assert.rejects(download.open(`${outer.url}/file`, { signal: never }), refusal(/https/));
  await assert.rejects(download.open(`${outer.url}/name`, { signal: never }), refusal(/private network/));
  await assert.rejects(download.open(`${outer.url}/round`, { signal: never }), refusal(/too many times/));
  assert.equal(String(await all(await download.open(`${outer.url}/on`, { signal: never }))), "sound");
  assert.deepEqual(inner.requests, []);
});

test("a file has a largest size, whether the server says it or not", async t => {
  const big = Buffer.alloc(3 * 1024 * 1024);
  const server = await web(t, {
    "/said": (_, response) => response.writeHead(200, { "Content-Type": "audio/mpeg", "Content-Length": big.length }).end(big),
    "/endless": (_, response) => {
      response.writeHead(200, { "Content-Type": "audio/mpeg" });
      const more = () => { while (response.write(big.subarray(0, 65536))); };
      response.on("drain", more);
      more();
    }
  });
  const download = downloads([server.host]);
  await assert.rejects(download.open(`${server.url}/said`, { signal: never }), refusal(/larger than 1 MB/));
  await assert.rejects(all(await download.open(`${server.url}/endless`, { signal: never })), refusal(/larger than 1 MB/));
  assert.equal(server.requests.length, 2);
});

test("a connection that breaks is taken up again where it ended", async t => {
  const bytes = Buffer.from(Array.from({ length: 300_000 }, (_, at) => at & 255));
  let breaks = 2;
  const server = await web(t, {
    "/a.mp3": (request, response) => {
      const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? "")?.[1] ?? 0);
      response.writeHead(from ? 206 : 200, { "Accept-Ranges": "bytes", "Content-Length": bytes.length - from, ...(from ? { "Content-Range": `bytes ${from}-${bytes.length - 1}/${bytes.length}` } : {}) });
      if (breaks-- > 0) response.write(bytes.subarray(from, from + 100_000), () => setTimeout(() => response.destroy(), 20));
      else response.end(bytes.subarray(from));
    },
    "/once.mp3": (_, response) => {
      response.writeHead(200, { "Content-Length": bytes.length });
      response.write(bytes.subarray(0, 1000), () => setTimeout(() => response.destroy(), 20));
    }
  });
  const download = downloads([server.host]);
  assert.ok(bytes.equals(await all(await download.open(`${server.url}/a.mp3`, { signal: never }))));
  assert.equal(server.requests.length, 3);
  await assert.rejects(all(await download.open(`${server.url}/once.mp3`, { signal: never })));
});

test("a link to a file says what it is, and a page or a wrong file is refused", async t => {
  const folder = await temporary(t);
  const server = await web(t, {
    "/My%20song.mp3": tone(folder, "a.mp3", { seconds: 5 }), "/tagged.flac": tone(folder, "b.flac", { tags: { title: "Tone B", artist: "Example" } }),
    "/page": { type: "text/html; charset=utf-8", text: "<!doctype html>" }, "/wrong.mp3": { type: "audio/mpeg", text: "<html>" },
    "/radio.pls": () => {}, "/live": (_, response) => { response.writeHead(200, { "Content-Type": "audio/mpeg", "icy-name": "Example Radio" }); response.write("x"); }
  });
  server.pages["/radio.pls"] = { type: "audio/x-scpls", text: `[playlist]\nNumberOfEntries=1\nFile1=${server.url}/live\nTitle1=Radio\n` };
  const links = new Links({ download: downloads([server.host]) });
  const resolve = async path => (await links.resolve(new URL(server.url + path), { signal: never })).tracks[0];
  const plain = await resolve("/My%20song.mp3");
  assert.deepEqual([plain.title, plain.artist, Math.round(plain.seconds)], ["My song", null, 5]);
  const tagged = await resolve("/tagged.flac");
  assert.deepEqual([tagged.title, tagged.artist, tagged.seconds], ["Tone B", "Example", 2]);
  assert.deepEqual(await resolve("/radio.pls"), { source: "link", ref: `${server.url}/radio.pls`, title: "Example Radio", artist: null, seconds: null, live: true });
  await assert.rejects(resolve("/page"), refusal(/web page/));
  await assert.rejects(resolve("/wrong.mp3"), refusal(/no sound I can read/));
  await assert.rejects(resolve("/none.mp3"), refusal(/nothing behind/));
  assert.equal(countRunning(), 0);
});

test("a playlist cannot lead into the own network", async t => {
  const inner = await web(t, { "/a.mp3": { type: "audio/mpeg", text: "secret" } });
  const outer = await web(t, {
    "/a.m3u": { type: "audio/x-mpegurl", text: `https://${inner.host}/a.mp3\n` },
    "/file.m3u": { type: "audio/x-mpegurl", text: "/etc/passwd\n" },
    "/hls.m3u8": { type: "application/vnd.apple.mpegurl", text: `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttps://${inner.host}/a.mp3\n#EXT-X-ENDLIST\n` },
    "/files.m3u8": { type: "application/vnd.apple.mpegurl", text: "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n" },
    "/key.m3u8": { type: "application/vnd.apple.mpegurl", text: "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-KEY:METHOD=AES-128,URI=\"key\"\n#EXTINF:2,\na.ts\n#EXT-X-ENDLIST\n" }
  });
  const links = new Links({ download: downloads([outer.host]) });
  const read = async path => {
    const { tracks: [track] } = await links.resolve(new URL(outer.url + path), { signal: never });
    return (await links.open(track, { signal: never })).toArray();
  };
  await assert.rejects(read("/a.m3u"), refusal(/private network/));
  await assert.rejects(read("/file.m3u"), refusal(/no address/));
  await assert.rejects(read("/hls.m3u8"), refusal(/private network/));
  await assert.rejects(read("/files.m3u8"), refusal(/https/));
  await assert.rejects(read("/key.m3u8"), refusal(/encrypted/));
  assert.deepEqual(inner.requests, []);
});

test("an HLS stream is joined from its files, from a list of qualities too", async t => {
  const folder = await temporary(t);
  tone(folder, "whole.ts", { seconds: 6, more: ["-f", "hls", "-hls_time", "2", "-hls_list_size", "0", "-hls_segment_filename", join(folder, "part%d.ts")] });
  const list = await readFile(join(folder, "whole.ts"), "utf8");
  const count = list.match(/#EXTINF/g).length;
  const server = await web(t, {
    "/all.m3u8": { type: "application/x-mpegURL", text: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000,CODECS="avc1.4d401f,mp4a.40.2"\nvideo.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=90000,CODECS="mp4a.40.2"\nsound.m3u8\n' },
    "/sound.m3u8": { type: "application/x-mpegURL", text: list },
    ...Object.fromEntries(Array.from({ length: count }, (_, at) => [`/part${at}.ts`, join(folder, `part${at}.ts`)]))
  });
  const links = new Links({ download: downloads([server.host]) });
  const { tracks: [track] } = await links.resolve(new URL(`${server.url}/all.m3u8`), { signal: never });
  assert.equal(Math.round(track.seconds), 6);
  const seconds = await render(await links.open(track, { signal: never }), join(folder, "out.ogg"), { config: parseConfig({}) });
  assert.ok(Math.abs(seconds - 6) < 0.2, `${seconds} s`);
  assert.ok(server.requests.every(({ path }) => path !== "/video.m3u8"));
});

test("a station that grows is followed from near its end", async t => {
  const text = (first, count, end = "") => `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:${first}\n${Array.from({ length: count }, (_, at) => `#EXTINF:1,\n${first + at}.ts\n`).join("")}${end}`;
  const lists = [text(10, 6), text(10, 6), text(12, 6), text(14, 5, "#EXT-X-ENDLIST\n")];
  const server = await web(t, { "/live.m3u8": (_, response) => response.writeHead(200, { "Content-Type": "application/x-mpegURL" }).end(lists.shift()) });
  for (let at = 10; at < 19; at++) server.pages[`/${at}.ts`] = { type: "video/mp2t", text: `${at} ` };
  const parts = [];
  for await (const part of readHls(new URL(`${server.url}/live.m3u8`), lists.shift(), { download: downloads([server.host]), signal: never })) parts.push(String(part));
  assert.equal(parts.join(""), "13 14 15 16 17 18 ");
});

test("a site that is switched off is named, and not fetched as a page", async () => {
  const sources = new Sources({ link: new Links({ download: downloads() }) });
  for (const link of ["https://www.youtube.com/watch?v=abc", "https://example.bandcamp.com/track/a", "https://open.spotify.com/track/0123456789abcdefghijkl"])
    await assert.rejects(sources.resolve(link, { signal: never }), refusal(/this site are switched off/), link);
  await assert.rejects(new Sources({}).resolve("https://example.com/a.mp3", { signal: never }), refusal(/^Links are switched off/));
  await assert.rejects(sources.resolve("a few words", { signal: never }), refusal(/cannot search/));
});

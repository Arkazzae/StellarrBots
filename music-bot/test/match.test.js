// Which entries are one recording, and the way from a Spotify link to one of them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Download } from "../src/net/download.js";
import { bestMatch, same, words } from "../src/sources/match.js";
import { metaTags, Spotify } from "../src/sources/spotify.js";
import { web } from "./helpers/web.js";

const signal = new AbortController().signal;
const named = (title, artist, seconds) => ({ title, artist, seconds });

test("words are compared without accents, case and punctuation", () => {
  assert.deepEqual(words("Żółta Łódź – Don't Stop!"), ["zolta", "lodz", "dont", "stop"]);
  assert.deepEqual(words("Björk & Sigur Rós"), ["bjork", "sigur", "ros"]);
});

test("the same recording is recognized under the names that stores and channels give it", () => {
  const wanted = named("Paper Boats", "The Example Band", 215);
  for (const found of [
    named("Paper Boats", "The Example Band", 215), named("paper boats", "THE EXAMPLE BAND", 213),
    named("The Example Band - Paper Boats (Official Video)", "Example Records", 217), named("Paper Boats", "TheExampleBand", 214),
    named("Paper Boats (2011 Remaster)", "The Example Band", 216), named("Paper Boats [Lyrics]", "The Example Band - Topic", 215)
  ]) assert.ok(same(wanted, found), JSON.stringify(found));
  assert.ok(same(named("Paper Boats (feat. Ada) - 2011 Remaster", "The Example Band, Ada", 215), named("Paper Boats", "The Example Band", 215)));
  assert.ok(same(named("Paper Boats - Live at Home", "The Example Band", 300), named("Paper Boats (Live at Home)", "The Example Band", 301)));
});

test("another recording, another song and a guess are not the same", () => {
  const wanted = named("Paper Boats", "The Example Band", 215);
  for (const found of [
    named("Paper Boats", "The Example Band", 240), named("Paper Boats", "The Example Band", null), named("Paper Boats", "Somebody Else", 215),
    named("Paper Boats (Live)", "The Example Band", 215), named("Paper Boats (Official Live Video)", "The Example Band", 215),
    named("Paper Boats (Karaoke Version)", "The Example Band", 215), named("Paper Boats cover", "The Example Band", 215),
    named("The Example Band - Paper Planes", "The Example Band", 215), named("Paper Boats (Slowed)", "The Example Band", 216)
  ]) assert.equal(same(wanted, found), false, JSON.stringify(found));
  assert.equal(same(named("Paper Boats", null, 215), named("Paper Boats", "The Example Band", 215)), false);
  assert.equal(same(named("Paper Boats", "The Example Band", null), named("Paper Boats", "The Example Band", 215)), false);
  assert.equal(same(named("!!!", "???", 215), named("Paper Boats", "The Example Band", 215)), false);
  assert.equal(bestMatch(wanted, [named("Paper Boats", "The Example Band", 218), named("Paper Boats", "The Example Band", 214)])?.seconds, 214);
});

test("the tags of a page are read as they are, with their entities", () => {
  assert.deepEqual(metaTags('<meta property="og:title" content="Rock &amp; Roll &#39;n&#x27; &quot;x&quot;"/><meta name="music:duration" content="208"><meta charset="utf-8">'),
    [["og:title", "Rock & Roll 'n' \"x\""], ["music:duration", "208"]]);
});

const page = tags => ({ type: "text/html", text: `<html><head>${tags.map(([name, content]) => `<meta name="${name}" content="${content}"/>`).join("")}</head><body>${"x".repeat(100_000)}</body></html>` });
const song = (title, artist, seconds) => page([["og:title", title], ["music:duration", seconds], ["music:musician_description", artist]]);
const id = number => String(number).padStart(22, "A");

/** A library that knows these tracks and finds everything for every question. */
const library = tracks => ({ search: async () => tracks.map(track => ({ source: "library", ref: track.title, ...track })), open: async track => ({ file: track.ref }) });

async function spotify(t, pages, searchable, playlist = 50) {
  const server = await web(t, pages);
  const source = new Spotify({
    download: new Download({ trustedHosts: [server.host], maxMegabytes: 5 }), playlist, searchable, site: server.url, log: { info() {}, warn() {}, error() {} }
  });
  return { server, resolve: path => source.resolve(new URL(`https://open.spotify.com${path}`), { signal }), source };
}

test("a link to a track plays the same recording from the library, or nothing", async t => {
  const { resolve, server } = await spotify(t, { [`/track/${id(1)}`]: song("Paper Boats", "The Example Band", 215), [`/track/${id(2)}`]: song("Rare", "Nobody", 100), [`/track/${id(3)}`]: page([["og:title", "Alone"]]) },
    [library([named("Paper Boats (Live)", "The Example Band", 215), named("Paper Boats", "The Example Band", 214)])]);
  assert.deepEqual((await resolve(`/track/${id(1)}?si=abc`)).tracks, [{ source: "library", ref: "Paper Boats", title: "Paper Boats", artist: "The Example Band", seconds: 214 }]);
  assert.equal((await resolve(`/intl-de/track/${id(1)}`)).tracks.length, 1);
  assert.match(server.requests[0].headers["user-agent"], /^music-bot/);
  await assert.rejects(resolve(`/track/${id(2)}`), { name: "Refusal", message: "I found no good match for “Rare” by Nobody, so I play nothing." });
  await assert.rejects(resolve(`/track/${id(3)}`), { name: "Refusal", message: /does not tell me/ });
  await assert.rejects(resolve(`/episode/${id(1)}`), { name: "Refusal", message: /a track, an album or a playlist/ });
});

test("an album plays what the library has and names the rest", async t => {
  const songs = [1, 2, 3, 4].map(number => ["music:song", `https://open.spotify.com/track/${id(number)}`]);
  const { resolve } = await spotify(t, {
    [`/album/${id(9)}`]: page([["og:title", "Album"], ...songs]), [`/track/${id(1)}`]: song("One", "Example", 100), [`/track/${id(2)}`]: song("Two", "Example", 200),
    [`/track/${id(3)}`]: song("Three", "Example", 300), [`/track/${id(4)}`]: song("Four", "Example", 400)
  }, [library([named("Three", "Example", 300), named("One", "Example", 101)])], 3);
  const { tracks, note } = await resolve(`/album/${id(9)}`);
  assert.deepEqual(tracks.map(({ title }) => title), ["One", "Three"]);
  assert.equal(note, "No good match for 1: Two by Example. I took the first 3, which is the most I take of a playlist.");
});

test("what only a site may have is looked for when its turn comes", async t => {
  const asked = [];
  const site = { sites: [], search: async words => { asked.push(words); return [{ source: "ytdlp", ref: "https://youtu.be/two", ...named("Two", "Example", 201) }]; }, open: async track => track.ref };
  const { resolve, source } = await spotify(t, {
    [`/playlist/${id(9)}`]: page([["music:song_count", 80], ...[1, 2].map(number => ["music:song", `https://open.spotify.com/track/${id(number)}`])]),
    [`/track/${id(1)}`]: song("One", "Example", 100), [`/track/${id(2)}`]: song("Two (feat. Ada)", "Example, Ada", 200)
  }, [library([named("One", "Example", 100)]), site]);
  const { tracks, note } = await resolve(`/playlist/${id(9)}`);
  assert.deepEqual([tracks.map(track => track.source), note, asked], [["library", "spotify"], "Spotify's page names only the first 2 of 80.", []]);
  assert.equal(await source.open(tracks[1], { signal }), "https://youtu.be/two");
  assert.deepEqual(asked, ["example two"]);
  await assert.rejects(source.open({ ...tracks[1], seconds: 90 }, { signal }), { name: "Refusal", message: /no good match/ });
});

test("without a library or a site there is nowhere to look", async t => {
  const { resolve, server } = await spotify(t, {}, []);
  await assert.rejects(resolve(`/track/${id(1)}`), { name: "Refusal", message: /only read names/ });
  assert.equal(server.requests.length, 0);
});

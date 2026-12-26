// A folder of music, searched by what the files say about themselves and by their names.
import assert from "node:assert/strict";
import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Library } from "../src/sources/library.js";
import { temporary, tone } from "./helpers/tones.js";

async function library(t, prepare) {
  const [folder, dataDir] = [await temporary(t), await temporary(t)];
  await prepare(folder);
  const lines = [];
  const log = { info: line => lines.push(line), warn: line => lines.push(line), error: line => lines.push(line) };
  const open = async () => {
    const found = new Library({ folder, rescanMinutes: 60, dataDir, log });
    t.after(() => found.stop());
    await found.start();
    await found.scan();
    return found;
  };
  return { folder, dataDir, lines, open };
}

const titles = tracks => tracks.map(({ title }) => title);

test("tracks are found by title, artist, album, folder and file name, the best one first", async t => {
  const { open } = await library(t, async folder => {
    await mkdir(join(folder, "Zespół Przykład"));
    tone(folder, "Zespół Przykład/01.flac", { seconds: 1, tags: { title: "Żółta łódź", artist: "Zespół Przykład", album: "Rzeka" } });
    tone(folder, "02.mp3", { seconds: 1, tags: { title: "Paper Boats and Trains", artist: "Example" } });
    tone(folder, "03.mp3", { seconds: 1, tags: { title: "Paper Boats", artist: "Example" } });
    tone(folder, "Untitled Morning.wav", { seconds: 1 });
    await writeFile(join(folder, "notes.txt"), "no music");
    await writeFile(join(folder, "broken.mp3"), "no music either");
  });
  const music = await open();
  assert.equal(music.size, 4);
  assert.deepEqual(titles(await music.search("paper boats")), ["Paper Boats", "Paper Boats and Trains"]);
  assert.deepEqual(titles(await music.search("example paper boats")), ["Paper Boats", "Paper Boats and Trains"]);
  assert.deepEqual(titles(await music.search("zolta LODZ")), ["Żółta łódź"]);
  assert.deepEqual(titles(await music.search("przyklad rzeka")), ["Żółta łódź"]);
  assert.deepEqual(titles(await music.search("untitled morn")), ["Untitled Morning"]);
  assert.deepEqual(await music.search("nowhere"), []);
  assert.deepEqual(await music.search("?!"), []);
  const [track] = await music.search("zolta");
  assert.deepEqual(track, { source: "library", ref: join("Zespół Przykład", "01.flac"), title: "Żółta łódź", artist: "Zespół Przykład", seconds: 1 });
  assert.deepEqual(await music.open(track), { file: join(music.folder, "Zespół Przykład", "01.flac") });
});

test("a restart reads only what has changed, and a file that is gone is forgotten", async t => {
  const { folder, dataDir, open, lines } = await library(t, async folder => {
    tone(folder, "a.wav", { seconds: 1 });
    tone(folder, "b.wav", { seconds: 1 });
  });
  const [a] = await (await open()).search("a");
  assert.match(lines.at(-1), /2 tracks, 2 new/);
  await rename(join(folder, "a.wav"), join(folder, "c.wav"));
  const again = await open();
  assert.match(lines.at(-1), /2 tracks, 1 new/);
  assert.deepEqual([titles(await again.search("a")), titles(await again.search("c"))], [[], ["c"]]);
  await assert.rejects(again.open(a), /not in the library/);
  lines.length = 0;
  await open();
  assert.deepEqual(lines, []);
  assert.equal(JSON.parse(await readFile(join(dataDir, "library.json"), "utf8")).folder, folder);
});

test("nothing outside the folder gets in, neither by a link nor by a stored path", async t => {
  const outside = await temporary(t);
  tone(outside, "outside.wav", { seconds: 1 });
  const { open } = await library(t, async folder => {
    tone(folder, "inside.wav", { seconds: 1 });
    await symlink(join(outside, "outside.wav"), join(folder, "link.wav"));
    await symlink(outside, join(folder, "more"));
  });
  const music = await open();
  assert.equal(music.size, 1);
  for (const ref of ["../outside.wav", join(outside, "outside.wav"), "/etc/passwd"]) await assert.rejects(music.open({ ref }), /not in the library/);
});

test("a folder that cannot be read is trouble that the health check names", async t => {
  const { folder, dataDir } = await library(t, async () => {});
  await rm(folder, { recursive: true });
  const troubles = new Map();
  const health = { trouble: (about, what) => troubles.set(about, what), fine: about => troubles.delete(about) };
  const music = new Library({ folder, rescanMinutes: 60, dataDir, log: { info() {}, warn() {}, error() {} }, health });
  t.after(() => music.stop());
  await music.start();
  await music.scan();
  assert.match(troubles.get("library"), /cannot be read/);
  await mkdir(folder);
  await music.scan();
  assert.equal(troubles.size, 0);
});

// Sound files for the tests, made of plain tones by ffmpeg. Nobody's music is needed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

export async function temporary(t) {
  const folder = await mkdtemp(join(tmpdir(), "music-bot-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

const codecs = { ".mp3": ["-b:a", "128k"], ".ogg": ["-c:a", "libopus"], ".oga": ["-c:a", "flac"], ".webm": ["-c:a", "libopus"], ".m4a": ["-c:a", "aac", "-movflags", "+faststart"], ".mp4": ["-c:a", "aac"], ".ts": ["-c:a", "aac"] };

/** Writes a file with one tone; its ending decides the format. Returns the path. */
export function tone(folder, name, { hz = 440, seconds = 2, level = 0.25, tags = {}, inputs = [], more = [] } = {}) {
  const path = join(folder, name);
  const { status, stderr } = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${hz}:sample_rate=44100:duration=${seconds}`,
    ...inputs, "-af", `volume=${level * 8}`, "-ac", "2", ...Object.entries(tags).flatMap(([tag, value]) => ["-metadata", `${tag}=${value}`]),
    ...codecs[extname(name)] ?? [], ...more, path]);
  assert.equal(status, 0, String(stderr));
  return path;
}

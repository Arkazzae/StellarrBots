import { parseArgs } from "node:util";
import { checkPrograms, startApp } from "./app.js";
import { ConfigError, loadSettings } from "./config.js";
import { createLog } from "./log.js";
import { ProgramError } from "./programs.js";
import { Refusal } from "./refusal.js";
import { render } from "./render.js";
import { redactor } from "./secret.js";
import { createSources } from "./sources/index.js";
import { length } from "./text.js";

const help = `Music Bot for Stellarr

  node src/main.js                              runs the bot
  node src/main.js --render <link> <out.ogg>    writes what the bot would play, without Stellarr
                                                <link> can also be a few words in quotation marks

  --config <file>     the configuration, by default CONFIG_FILE or /config/config.json
  --seconds <n>       with --render: the most seconds to write, for a radio station
`;

function commandLine() {
  try {
    return parseArgs({
      allowPositionals: true,
      options: { help: { type: "boolean", short: "h" }, render: { type: "boolean" }, config: { type: "string" }, seconds: { type: "string" } }
    });
  } catch { throw new ConfigError(["Unknown option. For help: node src/main.js --help"]); }
}

/** @param {(text: string) => string} redact */
function guard(redact) {
  const log = createLog({ redact, write: line => { process.stderr.write(line); } });
  // Node's own report of a crash would print whatever the error holds.
  process.on("uncaughtException", error => {
    log.error(`The bot has stopped: ${error instanceof Error ? error.stack : error}`);
    process.exit(1);
  });
}

/** @param {string[]} words @param {{ config?: string, seconds?: string }} options */
async function renderOne([what, file, ...rest], options) {
  if (!what || !file || rest.length) throw new ConfigError(["--render: expected a link and a file, for example --render https://example.com/song.mp3 song.ogg"]);
  const seconds = options.seconds === undefined ? undefined : Number(options.seconds);
  if (seconds !== undefined && !(seconds >= 1)) throw new ConfigError(["--seconds: expected a number."]);
  const { config } = loadSettings(process.env, { configFile: options.config, rendering: true });
  const log = createLog({ redact: text => text, write: line => { process.stderr.write(line); } });
  await checkPrograms(log);
  const sources = createSources(config, { dataDir: null, log });
  await sources.start();
  const signal = AbortSignal.timeout(60_000);
  try {
    // The bot answers from what it knows, and here nothing is known yet.
    await sources.library?.scan();
    const { tracks, note } = await sources.resolve(what, { signal });
    const [track] = tracks;
    process.stdout.write(`${track.artist ? `${track.artist} - ` : ""}${track.title}${track.seconds === null ? "" : ` (${length(track.seconds)})`}\n`);
    if (tracks.length > 1) process.stdout.write(`The first of ${tracks.length}.\n`);
    if (note) process.stdout.write(`${note}\n`);
    const written = await render(await sources.open(track, { signal: new AbortController().signal }), file, { config, seconds });
    process.stdout.write(`${file}: ${length(written)}\n`);
  } finally { sources.stop(); }
}

async function main() {
  guard(text => text);
  const { values: options, positionals } = commandLine();
  if (options.help) {
    process.stdout.write(help);
    return;
  }
  if (options.render) return renderOne(positionals, options);

  const settings = loadSettings(process.env, { configFile: options.config });
  const redact = redactor([settings.credential]);
  process.removeAllListeners("uncaughtException");
  guard(redact);
  const log = createLog({ redact });
  const app = await startApp(settings, { log });
  let stopping = false;
  for (const signal of /** @type {const} */ (["SIGTERM", "SIGINT"])) {
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      log.info("Stopping");
      await app.stop();
      process.exit(0);
    });
  }
  await app.connected.catch(async error => {
    await app.stop();
    throw new ConfigError([`@stellarr/sdk: ${error.message}`]);
  });
}

try { await main(); }
catch (error) {
  if (error instanceof ConfigError) process.stderr.write(`The configuration has to be corrected:\n${error.faults.map(fault => `- ${fault}`).join("\n")}\n`);
  else if (error instanceof Refusal || error instanceof ProgramError) process.stderr.write(`${error.message}${error.cause instanceof Error ? ` (${error.cause.message})` : ""}\n`);
  else throw error;
  process.exitCode = error instanceof ConfigError ? 2 : 1;
}

import { parseArgs } from "node:util";
import { rehearse, startApp } from "./app.js";
import { ConfigError, loadSettings } from "./config.js";
import { createLog } from "./log.js";
import { redactor } from "./secret.js";
import { day, hour, minute } from "./time.js";

const help = `GitHub Bot for Stellarr

  node src/main.js                       runs the bot
  node src/main.js --dry-run             looks once and prints the messages instead of posting them

  --config <file>        the configuration, by default CONFIG_FILE or /config/config.json
  --since <time>         with --dry-run: what counts as news, such as 30m, 24h or 7d (24h by default)
  --max-requests <n>     with --dry-run: the most requests to GitHub (20 by default)
`;

/** @param {string} text */
function duration(text) {
  const match = /^(\d{1,4})([mhd])$/.exec(text);
  if (!match) throw new ConfigError(["--since: expected a time like 30m, 24h or 7d."]);
  return Number(match[1]) * { m: minute, h: hour, d: day }[/** @type {"m" | "h" | "d"} */ (match[2])];
}

function commandLine() {
  try {
    return parseArgs({
      options: {
        help: { type: "boolean", short: "h" }, "dry-run": { type: "boolean" }, config: { type: "string" },
        since: { type: "string", default: "24h" }, "max-requests": { type: "string", default: "20" }
      }
    }).values;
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

async function main() {
  guard(text => text);
  const options = commandLine();
  if (options.help) {
    process.stdout.write(help);
    return;
  }
  const trial = options["dry-run"] === true;
  const settings = loadSettings(process.env, { configFile: options.config, printing: trial });
  const redact = redactor(Object.values(settings.secrets));
  process.removeAllListeners("uncaughtException");
  guard(redact);

  if (trial) {
    const requests = Number(options["max-requests"]);
    if (!Number.isInteger(requests) || requests < 1 || requests > 1000) throw new ConfigError(["--max-requests: expected a number from 1 to 1000."]);
    const log = createLog({ redact, write: line => { process.stderr.write(line); } });
    const result = await rehearse(settings, { log, print: text => { process.stdout.write(redact(text)); }, since: duration(options.since), requests });
    const usual = result.hourly ? ` In regular use: ${result.hourly} an hour, if the budget allows it.` : "";
    process.stdout.write(`\nRequests to GitHub: ${result.requests}.${usual}\n`);
    if (!result.settled) process.stdout.write("Not everything could be looked at, see above.\n");
    return;
  }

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
}

try { await main(); }
catch (error) {
  if (error instanceof ConfigError) process.stderr.write(`The configuration has to be corrected:\n${error.faults.map(fault => `- ${fault}`).join("\n")}\n`);
  else throw error;
  process.exitCode = 2;
}

import { parseArgs } from "node:util";
import { startApp } from "./app.js";
import { ConfigError, loadSettings } from "./config.js";
import { createLog } from "./log.js";
import { redactor } from "./secret.js";
import { rehearse } from "./try.js";

const help = `LLM Bot for Stellarr

  node src/main.js                       runs the bot
  node src/main.js --try "<question>"    asks the model once and prints the answer instead of posting it

  --config <file>     the configuration, by default CONFIG_FILE or /config/config.json
  --model <name>      with --try: another model than the first one of the configuration
  --image <file>      with --try: a picture to go with the question; --file is the same for any other file.
                      Both can be repeated.
`;

function commandLine() {
  try {
    return parseArgs({
      options: {
        help: { type: "boolean", short: "h" }, try: { type: "string" }, config: { type: "string" }, model: { type: "string" },
        image: { type: "string", multiple: true, default: [] }, file: { type: "string", multiple: true, default: [] }
      }
    }).values;
  } catch { throw new ConfigError(["Unknown option, or one without its value. For help: node src/main.js --help"]); }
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
  const trial = options.try !== undefined;
  const settings = loadSettings(process.env, { configFile: options.config, trial });
  const redact = redactor([settings.credential, ...Object.values(settings.keys)]);
  process.removeAllListeners("uncaughtException");
  guard(redact);

  if (trial) {
    const log = createLog({ redact, write: line => { process.stderr.write(line); } });
    const answer = await rehearse(settings, { question: options.try ?? "", model: options.model, files: [...options.image, ...options.file], log });
    process.stdout.write(`${redact(answer.text)}\n`);
    if (answer.declined) process.exitCode = 1;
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

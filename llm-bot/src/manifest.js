// Writes stellarr.bot.json, which says who the bot is and what it asks to be allowed:
//
//   node src/manifest.js --id robin --name "Robin" --for 0.8.0
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const help = `Writes the manifest of the bot, stellarr.bot.json

  node src/manifest.js --id <id> --name "<name>" [--for 0.8.0] [--version <1.2.3>] [--out <file>]

  --id        what people write after @, 2 to 32 characters: a-z, 0-9 and -, starting with a letter
  --name      what stands above the bot's messages
  --for       0.8.0 leaves out what that version of Stellarr does not know: being called with @ and reading the
              channel, and answering in private. Without it the manifest is for 0.8.1 and later.
  --version   1.0.0 with --for 0.8.0, otherwise 1.1.0. Stellarr takes each version once, so a change needs a new one.
  --out       another file, or - to print it
`;

/** The permissions that Stellarr knows from 0.8.1 on. */
export const conversations = ["mentions.respond", "history.read", "direct.respond"];

/** @param {{ id: string, name: string, version?: string, old?: boolean }} options `old`: for Stellarr 0.8.0. */
export function manifestOf({ id, name, old = false, version = old ? "1.0.0" : "1.1.0" }) {
  const what = old ? "What you ask is" : "Your question, recent messages in this channel or private conversation, and attachments are";
  return {
    protocol: 1, id, version, name,
    description: `Answers questions with a language model. ${what} sent to the provider that whoever runs this bot has chosen.`,
    author: { name: "Stellarr", url: "https://stellarr.online" },
    permissions: ["commands.respond", "messages.send", ...old ? [] : conversations],
    commands: [
      {
        name: "ask",
        description: "Asks the bot. Everybody in the channel sees the question and the answer.",
        options: [
          { name: "question", description: "What you want to know.", type: "string", required: true },
          { name: "model", description: "Another model than usual, by the name it has here.", type: "string", required: false }
        ]
      },
      { name: "ask-reset", description: "Makes the bot forget what was said in this channel before.", options: [] }
    ]
  };
}

/** What is wrong with the options, in words. @param {Record<string, string | boolean | undefined>} options */
function faultsOf({ id, name, version, for: target }) {
  const faults = [];
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{1,31}$/.test(id)) faults.push("--id: expected 2 to 32 characters of a-z, 0-9 and -, starting with a letter.");
  if (typeof name !== "string" || name.trim() === "" || Buffer.byteLength(name) > 64 || /\p{Cc}/u.test(name)) faults.push("--name: expected a name of at most 64 bytes.");
  if (version !== undefined && !/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(String(version))) faults.push("--version: expected three numbers such as 1.2.0.");
  if (target !== undefined && !/^0\.8(?:\.[0-9]+)?$/.test(String(target))) faults.push("--for: expected 0.8.0, or nothing for later versions.");
  return faults;
}

function main() {
  /** @type {Record<string, string | boolean | undefined>} */
  let options;
  try {
    options = parseArgs({
      options: {
        help: { type: "boolean", short: "h" }, id: { type: "string" }, name: { type: "string" }, for: { type: "string" }, version: { type: "string" }, out: { type: "string" }
      }
    }).values;
  } catch {
    process.stderr.write(help);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(help);
    return;
  }
  const faults = faultsOf(options);
  if (faults.length) {
    process.stderr.write(`${faults.join("\n")}\n`);
    process.exitCode = 2;
    return;
  }
  const { id, name, version, for: target, out } = /** @type {Record<string, string | undefined>} */ (options);
  const old = target === "0.8" || target === "0.8.0";
  const text = `${JSON.stringify(manifestOf({ id: id ?? "", name: name?.trim() ?? "", version, old }), null, 2)}\n`;
  if (out === "-") process.stdout.write(text);
  else {
    const file = out ?? fileURLToPath(new URL("../stellarr.bot.json", import.meta.url));
    writeFileSync(file, text);
    process.stdout.write(`${file}: @${id}, for Stellarr ${old ? "0.8.0" : "0.8.1 and later"}\n`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

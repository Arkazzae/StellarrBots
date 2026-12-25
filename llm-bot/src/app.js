// Puts the parts together: one connection to Stellarr, the models, and what the bot remembers.
import { connectBot } from "@stellarr/sdk/bots";
import { Answerer } from "./answerer.js";
import { createCall } from "./calls.js";
import { createCommands } from "./commands.js";
import { ConfigError } from "./config.js";
import { Declined } from "./declined.js";
import { Health } from "./health.js";
import { Jobs } from "./jobs.js";
import { Limits } from "./limits.js";
import { Line } from "./line.js";
import { reason } from "./log.js";
import { conversations } from "./manifest.js";
import { Memory } from "./memory.js";
import { Outlet } from "./outlet.js";
import { Model } from "./providers/index.js";
import { Store } from "./store.js";
import { counted } from "./text.js";
import { minute, second, sleep, within } from "./time.js";

/** A stop waits this long for messages on their way. Docker kills the process after ten seconds. */
const lastWait = 7 * second;

/** @param {import("./config.js").Settings} settings @param {import("./log.js").Log} log */
export const modelsOf = ({ config, keys }, log) =>
  config.models.map(model => new Model(model, { key: model.keyVariable === null ? null : keys[model.keyVariable], log }));

/**
 * @param {import("./config.js").Settings} settings
 * @param {{ log: import("./log.js").Log }} options
 */
export async function startApp(settings, { log }) {
  const { config, credential, instance, allowPlaintext, dataDir, healthPort } = settings;
  const manifest = JSON.parse(settings.manifest);
  const health = new Health();
  const store = await Store.open(dataDir, { log, health }).catch(error => {
    throw new ConfigError([`DATA_DIR: the folder ${dataDir} cannot be used: ${reason(error)}. It has to belong to the user the bot runs as.`]);
  });
  const listening = await health.listen(healthPort).catch(error => {
    throw new ConfigError([`HEALTH_PORT: cannot listen on port ${healthPort}: ${reason(error)}.`]);
  });

  const jobs = new Jobs({ log });
  const memory = new Memory(config, { store });
  const answerer = new Answerer({
    models: modelsOf(settings, log), config, bot: { id: manifest.id, name: manifest.name },
    limits: new Limits(config, { store }), line: new Line(config), health, log
  });
  /** @type {import("@stellarr/sdk/bots").Bot | null} */
  let bot = null;
  const outlet = new Outlet({ bot: () => bot, config, jobs, log });
  const parts = { answerer, memory, outlet, config, jobs, log };
  const sweeping = setInterval(() => { memory.sweep().catch(error => log.error("What is too old could not be removed", error)); }, 10 * minute);

  const stopping = new AbortController();
  /** @param {"info" | "warn" | "error"} level @returns {(...parts: unknown[]) => void} */
  const say = level => (...parts) => log[level](parts.map(String).join(" "));
  const connecting = connectBot({
    instance: instance ?? "", token: credential?.reveal() ?? "", allowPlaintext, manifests: [settings.manifest], signal: stopping.signal,
    commands: createCommands(parts),
    // An SDK from before 0.7.0 does not know `onCall` and never calls it. The braces keep the type check out of that.
    ...{ onCall: createCall(parts) },
    logger: { info: say("info"), warn: say("warn"), error: say("error") },
    onState: state => {
      if (state === "ready") {
        health.fine("bot");
        log.info("Connected to Stellarr");
      }
      if (state === "disabled") health.trouble("bot", "the bot is disabled on the Stellarr instance: Cockpit → Bots");
      if (state !== "closed" || stopping.signal.aborted) return;
      health.trouble("bot", "Stellarr refuses the bot's credential, or another program uses the same one");
      log.error("The bot stays disconnected until it is started again with a valid credential");
    }
  }).then(connected => { bot = connected; return null; }, error => (stopping.signal.aborted ? null : reason(error)));
  // It settles only once Stellarr answers, which may take long. A fault in the options above is there at once.
  const fault = await within(connecting, second / 10);
  if (fault) {
    clearInterval(sweeping);
    await listening.close();
    const newer = manifest.permissions?.some((/** @type {string} */ name) => conversations.includes(name));
    const hint = newer ? " If it is about a permission: this copy of the bot is made for Stellarr 0.8.0, and node src/manifest.js --for 0.8.0 writes the manifest for that." : "";
    throw new ConfigError([`The connection cannot be set up. ${fault}${hint}`]);
  }
  log.info(`${manifest.name} (@${manifest.id}) starts with ${counted(config.models.length, "model")}: ${config.models.map(({ name, model }) => `${name} (${model})`).join(", ")}`);

  return {
    health,
    healthPort: listening.port,
    store,
    async stop() {
      clearInterval(sweeping);
      // Who waits for an answer is told first, while the connection is still there.
      await within(jobs.stop(new Declined(config.texts.stopped)).then(() => sleep(second / 5)), lastWait);
      stopping.abort(new Error("stopped"));
      await bot?.closed;
      await listening.close();
    }
  };
}

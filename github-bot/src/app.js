// Puts the parts together: what runs depends on which credentials there are.
import { readFileSync } from "node:fs";
import { connectBot } from "@stellarr/sdk/bots";
import { createCommands } from "./commands.js";
import { ConfigError } from "./config.js";
import { botDelivery } from "./delivery/bot.js";
import { printDelivery } from "./delivery/print.js";
import { webhookDelivery } from "./delivery/webhook.js";
import { Budget } from "./github/budget.js";
import { GitHub, Reader } from "./github/client.js";
import { Health } from "./health.js";
import { reason } from "./log.js";
import { Outbox } from "./outbox.js";
import { Poller } from "./poller.js";
import { Store } from "./store.js";
import { counted } from "./text.js";
import { minute, Pause, second } from "./time.js";

/** A stop waits this long for a message on its way. Docker kills the process after ten seconds. */
const lastWait = 8 * second;

const manifest = readFileSync(new URL("../stellarr.bot.json", import.meta.url), "utf8");

/**
 * Repeats a step until told to stop, at the time the step itself asks for.
 * @param {() => Promise<number>} step
 * @param {import("./log.js").Log} log
 */
function repeat(step, log) {
  const pause = new Pause();
  let stopped = false;
  const done = (async () => {
    while (!stopped) {
      let next = Date.now() + 30 * second;
      try { next = await step(); }
      catch (error) { log.error("Unexpected error, next attempt in 30 s", error); }
      // Never one long sleep: a machine that was suspended, or a changed clock, is noticed within a minute.
      if (!stopped) await pause.sleep(Math.min(next - Date.now(), minute));
    }
  })();
  return { done, wake: () => pause.wake(), stop: () => { stopped = true; pause.wake(); } };
}

/**
 * @param {import("./config.js").Settings} settings
 * @param {{ log: import("./log.js").Log }} options
 */
export async function startApp({ config, secrets, instance, allowPlaintext, dataDir, githubApi, healthPort }, { log }) {
  const health = new Health();
  const store = await Store.open(dataDir, { log, health }).catch(error => {
    throw new ConfigError([`DATA_DIR: the folder ${dataDir} cannot be used: ${reason(error)}. It has to belong to the user the bot runs as.`]);
  });
  /** @type {Poller | null} */
  let poller = null;
  const github = new GitHub({
    token: secrets.github,
    budget: new Budget({ perHour: config.requestsPerHour, used: store.state.requests }),
    log,
    api: githubApi,
    onTokenExpiry: at => { poller?.tokenEnds(at).catch(error => log.error("The note about the token could not be stored", error)); }
  });
  const reader = new Reader(github);
  const listening = await health.listen(healthPort).catch(error => {
    throw new ConfigError([`HEALTH_PORT: cannot listen on port ${healthPort}: ${reason(error)}.`]);
  });
  if (!secrets.github) log.info("No GitHub token: only public repositories can be seen, without security alerts, and less often");

  /** @type {ReturnType<typeof repeat>[]} */
  const loops = [];
  const stopping = new AbortController();
  /** @type {import("@stellarr/sdk/bots").Bot | null} */
  let bot = null;
  /** Called when the owner of a server has chosen other channels. */
  let channelsChanged = () => {};

  // One connection serves both: the answers to /github and, with "delivery": "bot", the reports.
  if (secrets.bot && instance) {
    if (!config.commandChannels) log.info("commandChannels is not set: outside botChannel, /github says only what anyone can see on GitHub");
    /** @param {"info" | "warn" | "error"} level @returns {(...parts: unknown[]) => void} */
    const say = level => (...parts) => log[level](parts.map(String).join(" "));
    // Not awaited: it settles only once Stellarr answers, and asking GitHub does not wait for that.
    connectBot({
      instance, token: secrets.bot.reveal(), allowPlaintext, manifests: [manifest], signal: stopping.signal,
      commands: createCommands({ reader, config, log }),
      logger: { info: say("info"), warn: say("warn"), error: say("error") },
      onDestinations: () => channelsChanged(),
      onState: state => {
        if (state === "ready") {
          health.fine("bot");
          // The SDK reports a lost connection, and nobody could tell from the log that it is back.
          log.info("Connected to Stellarr");
        }
        if (state === "disabled") health.trouble("bot", "the bot is disabled on the Stellarr instance: Cockpit → Bots");
        if (state !== "closed" || stopping.signal.aborted) return;
        health.trouble("bot", "Stellarr refuses the bot's credential, or another program uses the same one");
        log.error("The bot stays disconnected until it is started again with a valid credential");
      }
    }).then(connected => { bot = connected; }, error => {
      // Apart from a stop, only a fault in the options above ends here. No retry helps, so the process ends with it.
      if (!stopping.signal.aborted) throw error;
    });
  } else log.info("No bot credential: commands are off");

  const delivery = config.delivery === "bot"
    ? botDelivery({ bot: () => bot, channel: config.botChannel })
    : secrets.webhook ? webhookDelivery({ url: secrets.webhook, allowPlaintext }) : null;
  if (delivery) {
    const outbox = new Outbox({ store, delivery, config, health, log });
    const sending = repeat(() => outbox.step(), log);
    channelsChanged = () => { outbox.hurry(); sending.wake(); };
    const asking = new Poller({ store, reader, config, health, log, onReports: sending.wake });
    poller = asking;
    await asking.start();
    loops.push(sending, repeat(() => asking.step(), log));
    log.info(`Watching ${counted(config.repositories.length, "repository", "repositories")}`);
  } else log.info("No webhook address: reports are off");

  return {
    health,
    healthPort: listening.port,
    store,
    async stop() {
      // The loops first, so that a message on its way can still use the connection.
      loops.forEach(loop => loop.stop());
      const late = new Pause();
      await Promise.race([Promise.all(loops.map(loop => loop.done)), late.sleep(lastWait)]);
      late.wake();
      stopping.abort(new Error("stopped"));
      await bot?.closed;
      await listening.close();
    }
  };
}

/**
 * One look at everything, with the messages printed instead of sent and nothing stored.
 * @param {import("./config.js").Settings} settings
 * @param {{ log: import("./log.js").Log, print: (text: string) => void, since: number, requests: number }} options
 *   `since`: what is younger counts as news. `requests`: the most that may be asked.
 */
export async function rehearse({ config: chosen, secrets, githubApi }, { log, print, since, requests }) {
  const config = { ...chosen, batchSeconds: 0, quietHours: null };
  const store = Store.inMemory();
  const health = new Health();
  const github = new GitHub({ token: secrets.github, budget: new Budget({ perHour: requests, forCommands: 0 }), log, api: githubApi });
  // The pace and the deliveries of a trial run are of no interest; what went wrong is.
  const quiet = { ...log, info: () => {} };
  const poller = new Poller({ store, reader: new Reader(github), config, health, log: quiet, cutoff: Date.now() - since });
  const outbox = new Outbox({ store, delivery: printDelivery(print), config, health, log: quiet });
  await poller.start();
  while (await poller.step() <= Date.now());
  const pause = new Pause();
  for (let next = await outbox.step(); next !== Infinity; next = await outbox.step()) await pause.sleep(next - Date.now());
  return { requests: github.requests, settled: poller.settled, hourly: Math.round(poller.hourly()) };
}

// Puts the parts together: one connection to Stellarr, one player for each server, and the sources they share.
import { decline } from "@stellarr/sdk/bots";
import { readFileSync } from "node:fs";
import { createCommands } from "./commands.js";
import { ConfigError } from "./config.js";
import { Health } from "./health.js";
import { reason } from "./log.js";
import { Player } from "./player.js";
import { canLimit } from "./programs.js";
import { selfTest } from "./render.js";
import { createSources } from "./sources/index.js";
import { connect as connectToStellarr } from "./stellarr.js";
import { Store } from "./store.js";

const manifest = readFileSync(new URL("../stellarr.bot.json", import.meta.url), "utf8");
const { id } = JSON.parse(manifest);

/** What could not be said in a channel is said with the next answer. This many are kept. */
const keptNotes = 3;

/** Fails with a ConfigError when a program is missing or cannot do what the bot needs. @param {import("./log.js").Log} log */
export async function checkPrograms(log) {
  await selfTest().catch(error => {
    throw new ConfigError([`ffmpeg: it has to be installed, with ffprobe and with libopus: ${reason(error)}`]);
  });
  if (!canLimit()) log.warn("prlimit is not installed, so ffmpeg and yt-dlp run without a limit of their memory");
}

/**
 * @param {import("./config.js").Settings} settings
 * @param {{
 *   log: import("./log.js").Log, connect?: typeof connectToStellarr, clock?: import("./sound/pace.js").Clock,
 *   sources?: import("./sources/index.js").Sources
 * }} options All but `log` are for the tests, which bring a voice channel, a faster clock and music of their own.
 */
export async function startApp({ config, credential, instance, allowPlaintext, dataDir, healthPort }, { log, connect = connectToStellarr, clock, sources: given }) {
  const health = new Health();
  await checkPrograms(log);
  const store = await Store.open(dataDir, { log, health }).catch(error => {
    throw new ConfigError([`DATA_DIR: the folder ${dataDir} cannot be used: ${reason(error)}. It has to belong to the user the bot runs as.`]);
  });
  const sources = given ?? createSources(config, { dataDir, log, health });
  await sources.start().catch(error => { throw new ConfigError([`ytdlp: ${reason(error)}`]); });
  const listening = await health.listen(healthPort).catch(error => {
    throw new ConfigError([`HEALTH_PORT: cannot listen on port ${healthPort}: ${reason(error)}.`]);
  });

  /** @type {import("@stellarr/sdk/bots").Bot | null} */
  let bot = null;
  /** @type {Map<string, { player: Player, text: string | null, notes: string[] }>} */
  const servers = new Map();
  const stopping = new AbortController();

  /** The music of one server. `text` is the text channel where somebody last called the bot. @param {string} installationId */
  function serverOf(installationId) {
    let server = servers.get(installationId);
    if (!server) {
      const player = new Player({
        config, sources, log, clock, saved: store.state.servers[installationId],
        tell: text => say(installationId, text),
        onChange: () => store.keep(installationId, player.save())
      });
      server = { player, text: null, notes: [] };
      servers.set(installationId, server);
    }
    return server;
  }

  /** Posts a message, if the owner of the server allows it in that channel. @param {string} installationId @param {string} text */
  function say(installationId, text) {
    const server = serverOf(installationId);
    const channelId = server.text;
    if (channelId && bot?.destinations.some(place => place.installationId === installationId && place.channelId === channelId))
      bot.send({ installationId, channelId, text }).catch(error => log.warn("A message was not posted", error));
    else server.notes = [...server.notes, text].slice(-keptNotes);
  }

  const { commands, onCall } = createCommands({
    sources, config, log, id, clock,
    players: { of: installationId => serverOf(installationId).player, playing: () => [...servers.values()].filter(({ player }) => player.joined).length },
    tell: ({ installationId }, text) => say(installationId, text)
  });

  /**
   * Remembers where to say something later, and adds to an answer what could not be said before.
   * @template {import("./stellarr.js").Call} C
   * @param {(call: C) => Promise<string | import("@stellarr/sdk/bots").Decline>} handler
   */
  const inChannel = handler => async (/** @type {C} */ call) => {
    const server = serverOf(call.installationId);
    if (!call.channelId) return decline();
    server.text = call.channelId;
    const answer = await handler(call);
    if (typeof answer !== "string") return answer;
    const whole = [...server.notes.splice(0), answer].join("\n");
    return whole.length <= 2000 ? whole : answer;
  };

  /** @param {"info" | "warn" | "error"} level @returns {(...parts: unknown[]) => void} */
  const write = level => (...parts) => log[level](parts.map(String).join(" "));
  // Not awaited: it settles only once Stellarr answers, and stopping has to work before that.
  const connected = connect({
    instance: /** @type {string} */ (instance), token: /** @type {import("./secret.js").Secret} */ (credential).reveal(), allowPlaintext,
    manifests: [manifest], signal: stopping.signal,
    commands: Object.fromEntries(Object.entries(commands).map(([name, handler]) => [name, inChannel(handler)])),
    onCall: inChannel(onCall),
    logger: { info: write("info"), warn: write("warn"), error: write("error") },
    onState: state => {
      if (state === "ready") {
        health.fine("bot");
        log.info("Connected to Stellarr");
      }
      if (state === "disabled") health.trouble("bot", "the bot is disabled on the Stellarr instance: Cockpit → Bots");
      if (state !== "closed" || stopping.signal.aborted) return;
      health.trouble("bot", "Stellarr refuses the bot's credential, or another program uses the same one");
      log.error("The bot stays disconnected until it is started again with a valid credential");
      for (const { player } of servers.values()) player.leave().catch(error => log.warn("Leaving failed", error));
    }
  }).then(ready => {
    bot = ready;
    if (ready.state === "ready" && !ready.features.includes("voice.play"))
      log.error("This Stellarr does not let bots play in voice channels. The bot needs Stellarr 0.8.1 or later");
  });

  return {
    health,
    healthPort: listening.port,
    servers,
    /** Rejects for a mistake in the options, which no retry helps. */
    connected: connected.catch(error => { if (!stopping.signal.aborted) throw error; }),
    async stop() {
      // The players first, so that they can still leave the voice channels.
      await Promise.allSettled([...servers.values()].map(({ player }) => player.leave()));
      sources.stop();
      stopping.abort(new Error("stopped"));
      await bot?.closed;
      await store.save().catch(() => {});
      await listening.close();
    }
  };
}

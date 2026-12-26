// Choices come from one JSON file, the credential from the environment or from a file named by it.
// Every fault is collected and named at once, and none of the messages repeats a value that could be a secret.
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { instanceFault } from "./addresses.js";
import { Secret } from "./secret.js";
import { sites } from "./sources/ytdlp.js";

/**
 * @typedef {object} Config
 * @property {{ folder: string, rescanMinutes: number } | null} library
 * @property {{ enabled: boolean, trustedHosts: string[] }} links
 * @property {{ enabled: boolean, sites: string[], cookiesFile: string | null }} ytdlp
 * @property {boolean} spotify
 * @property {number} bitrate In kbit/s.
 * @property {number | null} loudness In LUFS, or null to leave every track as it is.
 * @property {number} volume In percent.
 * @property {boolean} announce
 * @property {"anyone" | "vote"} skip
 * @property {number} leaveAfterMinutes
 * @property {{ queue: number, perMember: number, playlist: number, minutes: number, megabytes: number, servers: number }} limits
 *
 * @typedef {object} Settings
 * @property {Config} config
 * @property {Secret | null} credential
 * @property {string | null} instance
 * @property {boolean} allowPlaintext
 * @property {string} dataDir
 * @property {number} healthPort
 */

export class ConfigError extends Error {
  /** @param {string[]} faults */
  constructor(faults) {
    super(faults.join("\n"));
    this.name = "ConfigError";
    this.faults = faults;
  }
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);

/** Reads the members of an object and complains about the ones nobody knows. */
class Fields {
  /** @param {unknown} value @param {string} path @param {string[]} names @param {string[]} faults */
  constructor(value, path, names, faults) {
    this.path = path;
    this.faults = faults;
    this.values = isObject(value) ? value : {};
    if (!isObject(value)) faults.push(`${path || "file"}: expected an object {…}.`);
    for (const name of Object.keys(this.values)) {
      if (!names.includes(name)) faults.push(`${this.at(name)}: unknown field. Known ones: ${names.join(", ")}.`);
    }
  }

  /** @param {string} name */
  at(name) { return this.path ? `${this.path}.${name}` : name; }

  /**
   * @template T
   * @param {string} name
   * @param {T} usual
   * @param {(value: any) => T | undefined} read Undefined for a value it does not take.
   * @param {string} expected
   */
  take(name, usual, read, expected) {
    const value = this.values[name];
    if (value === undefined) return usual;
    const found = read(value);
    if (found !== undefined) return found;
    this.faults.push(`${this.at(name)}: ${expected}.`);
    return usual;
  }

  /** @param {string} name @param {number} usual @param {number} least @param {number} most */
  number(name, usual, least, most) {
    return this.take(name, usual, value => (Number.isInteger(value) && value >= least && value <= most ? value : undefined),
      `expected a whole number from ${least} to ${most}`);
  }

  /** @param {string} name @param {boolean} usual */
  flag(name, usual) { return this.take(name, usual, value => (typeof value === "boolean" ? value : undefined), "expected true or false"); }
}

const absolute = (/** @type {unknown} */ path) => (typeof path === "string" && isAbsolute(path) ? path : undefined);
const host = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:]+\])(?::\d{1,5})?$/i;

/** @param {unknown} value The parsed file. @returns {Config} */
export function parseConfig(value) {
  /** @type {string[]} */
  const faults = [];
  const fields = new Fields(value, "", ["library", "links", "ytdlp", "spotify", "bitrate", "loudness", "volume", "announce", "skip", "leaveAfterMinutes", "limits"], faults);
  const inside = (/** @type {string} */ name, /** @type {string[]} */ names) => new Fields(fields.values[name] ?? {}, name, names, faults);

  const library = inside("library", ["folder", "rescanMinutes"]);
  const folder = library.take("folder", /** @type {string | null} */ (null), absolute, "expected the whole path of a folder, for example /music");
  if (isObject(fields.values.library) && library.values.folder === undefined) faults.push("library.folder: the folder with the music is missing.");
  const links = inside("links", ["enabled", "trustedHosts"]);
  const ytdlp = inside("ytdlp", ["enabled", "sites", "cookiesFile"]);
  const limits = inside("limits", ["queue", "perMember", "playlist", "minutes", "megabytes", "servers"]);
  const known = Object.keys(sites);

  /** @type {Config} */
  const config = {
    library: folder === null ? null : { folder, rescanMinutes: library.number("rescanMinutes", 60, 1, 1440) },
    links: {
      enabled: links.flag("enabled", true),
      trustedHosts: links.take("trustedHosts", /** @type {string[]} */ ([]), list => (Array.isArray(list) && list.every(name => typeof name === "string" && host.test(name)) ? list : undefined),
        'expected a list of names, for example ["radio.lan:8000"]')
    },
    ytdlp: {
      enabled: ytdlp.flag("enabled", false),
      sites: ytdlp.take("sites", known, list => (Array.isArray(list) && list.length > 0 && list.every(name => known.includes(name)) ? [...new Set(list)] : undefined),
        `expected a list of some of these: ${known.join(", ")}`),
      cookiesFile: ytdlp.take("cookiesFile", /** @type {string | null} */ (null), absolute, "expected the whole path of a file")
    },
    spotify: fields.flag("spotify", true),
    bitrate: fields.number("bitrate", 128, 32, 192),
    loudness: fields.take("loudness", /** @type {number | null} */ (-16), value => (value === false ? null : typeof value === "number" && value >= -30 && value <= -8 ? value : undefined),
      "expected a number from -30 to -8, or false"),
    volume: fields.number("volume", 100, 1, 150),
    announce: fields.flag("announce", false),
    skip: fields.take("skip", /** @type {"anyone" | "vote"} */ ("anyone"), way => (way === "anyone" || way === "vote" ? way : undefined), 'expected "anyone" or "vote"'),
    leaveAfterMinutes: fields.number("leaveAfterMinutes", 5, 1, 1440),
    limits: {
      queue: limits.number("queue", 200, 1, 1000), perMember: limits.number("perMember", 50, 1, 1000), playlist: limits.number("playlist", 50, 1, 200),
      minutes: limits.number("minutes", 240, 1, 1440), megabytes: limits.number("megabytes", 600, 1, 10_000), servers: limits.number("servers", 5, 1, 100)
    }
  };
  if (faults.length) throw new ConfigError(faults);
  return config;
}

/** JSON's own message quotes the text around the fault, and that text may be a secret put in the wrong file. */
function parseJson(/** @type {string} */ text, /** @type {string} */ path) {
  try { return JSON.parse(text.replace(/^\ufeff/, "")); }
  catch (error) {
    const position = /position (\d+)/.exec(error instanceof Error ? error.message : "")?.[1];
    const where = position ? ` The fault is near line ${text.slice(0, Number(position)).split("\n").length}.` : "";
    throw new ConfigError([`${path}: this is not valid JSON.${where}`]);
  }
}

/** @param {string} path @param {string} what */
function readText(path, what) {
  try { return readFileSync(path, "utf8"); }
  catch (error) {
    throw new ConfigError([`${what}: the file ${path} cannot be read (${/** @type {NodeJS.ErrnoException} */ (error).code ?? "error"}).`]);
  }
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ configFile?: string, rendering?: boolean }} [options] `rendering`: nothing is sent to Stellarr, so its address and credential are not asked for.
 * @returns {Settings}
 */
export function loadSettings(env, { configFile, rendering = false } = {}) {
  /** @type {string[]} */
  const faults = [];
  /** Unraid passes a field left empty as an empty variable, which means the same as none. @param {string} name */
  const text = name => env[name]?.trim() || null;

  const direct = text("STELLARR_BOT_TOKEN");
  const file = text("STELLARR_BOT_TOKEN_FILE");
  let token = direct;
  if (direct && file) faults.push("STELLARR_BOT_TOKEN: set either STELLARR_BOT_TOKEN or STELLARR_BOT_TOKEN_FILE, not both.");
  else if (file && !rendering) {
    try {
      token = readText(file, "STELLARR_BOT_TOKEN_FILE").trim();
      if (token === "") faults.push(`STELLARR_BOT_TOKEN_FILE: the file ${file} is empty.`);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      faults.push(...error.faults);
    }
  }
  if (token && /[^\x21-\x7e]/.test(token)) faults.push("STELLARR_BOT_TOKEN: a credential has no spaces and no characters outside ASCII.");
  const instance = text("STELLARR_URL");
  const allowPlaintext = text("STELLARR_ALLOW_PLAINTEXT") === "true";
  if (!rendering) {
    if (!direct && !file) faults.push("STELLARR_BOT_TOKEN: the credential is missing. Cockpit → Bots shows it once when the bot is admitted.");
    if (!instance) faults.push("STELLARR_URL: the address of Stellarr is missing, for example https://chat.example.com.");
    const fault = instance && instanceFault(instance, { allowPlaintext });
    if (fault) faults.push(`STELLARR_URL: ${fault}`);
  }

  // Every field has a default, so the usual place may be empty. A file that somebody names has to be there.
  const named = configFile ?? text("CONFIG_FILE");
  const path = named ?? "/config/config.json";
  /** @type {Config | null} */
  let config = null;
  try { config = parseConfig(named || existsSync(path) ? parseJson(readText(path, "Configuration"), path) : {}); }
  catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    faults.push(...error.faults);
  }
  const healthPort = Number(text("HEALTH_PORT") ?? 8379);
  if (!Number.isInteger(healthPort) || healthPort < 1 || healthPort > 65535) faults.push("HEALTH_PORT: expected the number of a port.");

  if (faults.length || !config) throw new ConfigError(faults);
  return { config, credential: token ? new Secret(token) : null, instance, allowPlaintext, dataDir: text("DATA_DIR") ?? "/data", healthPort };
}

// Choices come from one JSON file, credentials from the environment or from files named by it.
// Every fault is collected and named at once, and none of the messages repeats a value that could be a secret.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { apiFault, instanceFault } from "./addresses.js";
import { providers } from "./providers/index.js";
import { Secret } from "./secret.js";
import { longestText, texts } from "./texts.js";

/**
 * @typedef {object} ModelConfig
 * @property {string} name What people type after `model:`.
 * @property {import("./providers/index.js").ProviderName} provider
 * @property {string} model The provider's own name of the model.
 * @property {string} baseUrl
 * @property {string | null} keyVariable
 * @property {string | boolean | null} thinking In the provider's own words. Null leaves it to the provider.
 * @property {number} maxOutputTokens
 * @property {number} contextTokens
 * @property {import("./providers/provider.js").FileKind[] | null} accepts Null for what is usual with this provider.
 *
 * @typedef {object} Config
 * @property {ModelConfig[]} models The first one is the default.
 * @property {Map<string, string>} channels The name of another default for a channel.
 * @property {string} system
 * @property {string} timeZone
 * @property {number} answerSeconds
 * @property {{ messages: number, characters: number, attachments: number }} history
 * @property {{ exchanges: number, hours: number }} memory
 * @property {{ memberPerMinute: number, memberPerDay: number, perMinute: number, perDay: number, tokensPerDay: number,
 *   atOnce: number, waiting: number, answerCharacters: number }} limits
 * @property {import("./texts.js").Texts} texts
 *
 * @typedef {object} Settings
 * @property {Config} config
 * @property {Record<string, Secret | null>} keys By the name of the variable.
 * @property {Secret | null} credential
 * @property {string | null} instance
 * @property {boolean} allowPlaintext
 * @property {string} dataDir
 * @property {number} healthPort
 * @property {string} manifest The text of stellarr.bot.json.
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

  /** @param {string} name @param {RegExp} pattern @param {string} expected */
  text(name, pattern, expected) {
    if (this.values[name] === undefined) this.faults.push(`${this.at(name)}: missing, ${expected}.`);
    return this.take(name, "", value => (typeof value === "string" && pattern.test(value) ? value : undefined), expected);
  }

  /**
   * An object of whole numbers: `usual` holds the names and the defaults, `ranges` what is allowed.
   * @template {Record<string, number>} T
   * @param {string} name
   * @param {T} usual
   * @param {Record<keyof T, [number, number]>} ranges
   * @returns {T}
   */
  numbers(name, usual, ranges) {
    const inner = new Fields(this.values[name] ?? {}, this.at(name), Object.keys(usual), this.faults);
    return /** @type {T} */ (Object.fromEntries(Object.entries(usual).map(([field, value]) => [field, inner.number(field, value, ...ranges[field])])));
  }
}

const fileKinds = /** @type {const} */ (["picture", "pdf", "audio"]);

/** @param {unknown} value @param {string[]} faults @returns {ModelConfig[]} */
function modelsOf(value, faults) {
  if (!Array.isArray(value) || value.length === 0) {
    faults.push("models: expected a list of at least one model. README.md has an example for each provider.");
    return [];
  }
  const seen = new Set();
  return value.map((item, index) => {
    const path = `models[${index}]`;
    const fields = new Fields(item, path,
      ["name", "provider", "model", "baseUrl", "apiKeyVariable", "thinking", "maxOutputTokens", "contextTokens", "accepts"], faults);
    const known = Object.keys(providers);
    const provider = /** @type {import("./providers/index.js").ProviderName} */ (
      fields.text("provider", new RegExp(`^(?:${known.join("|")})$`), `expected one of ${known.join(", ")}`));
    const chosen = providers[provider];
    const name = fields.text("name", /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,31}$/u, "expected a short name without spaces, which people type after model:");
    if (name !== "" && seen.has(name.toLowerCase())) faults.push(`${path}.name: another model has this name already.`);
    seen.add(name.toLowerCase());
    if (chosen && chosen.baseUrl === null && fields.values.baseUrl === undefined) faults.push(`${path}.baseUrl: missing, this provider has no usual address.`);
    const address = fields.take("baseUrl", chosen?.baseUrl ?? "", text => (typeof text === "string" ? text : undefined), "expected an address");
    const wrong = address === "" ? null : apiFault(address);
    if (wrong) faults.push(`${path}.baseUrl: ${wrong}.`);
    return {
      name, provider,
      model: fields.text("model", /^[\x21-\x7e]{1,200}$/, "expected the provider's name of the model"),
      baseUrl: address.replace(/\/+$/, ""),
      keyVariable: fields.take("apiKeyVariable", chosen?.keyVariable ?? null,
        text => (typeof text === "string" && /^[A-Z][A-Z0-9_]{2,63}$/.test(text) ? text : undefined),
        "expected the name of an environment variable in capital letters, not the key itself"),
      thinking: fields.take("thinking", /** @type {string | boolean | null} */ (null),
        level => (typeof level === "boolean" || (typeof level === "string" && /^[a-z]{1,16}$/.test(level)) ? level : undefined),
        'expected a level such as "low" in the provider\'s own words'),
      maxOutputTokens: fields.number("maxOutputTokens", 8192, 64, 65_536),
      contextTokens: fields.number("contextTokens", 16_384, 2048, 1_048_576),
      accepts: fields.take("accepts", /** @type {import("./providers/provider.js").FileKind[] | null} */ (null),
        list => (Array.isArray(list) && list.every(kind => fileKinds.includes(kind)) ? list : undefined),
        `expected a list of any of ${fileKinds.join(", ")}`)
    };
  });
}

/** The sentences of texts.js, with those that the configuration replaces. @param {unknown} value @param {string[]} faults */
function textsOf(value, faults) {
  const names = /** @type {(keyof typeof texts)[]} */ (Object.keys(texts));
  const fields = new Fields(value ?? {}, "texts", names, faults);
  const isText = (/** @type {unknown} */ text) => typeof text === "string" && text.trim() !== "" && text.length <= longestText && !/\p{Cc}/u.test(text);
  return /** @type {typeof texts} */ (Object.fromEntries(names.map(name =>
    [name, fields.take(name, texts[name], text => (isText(text) ? text.trim() : undefined), `expected one line of 1 to ${longestText} characters`)])));
}

/** @param {unknown} value The parsed file. @returns {Config} */
export function parseConfig(value) {
  /** @type {string[]} */
  const faults = [];
  const fields = new Fields(value, "", ["models", "channels", "system", "timeZone", "answerSeconds", "history", "memory", "limits", "texts"], faults);
  const models = modelsOf(fields.values.models, faults);

  /** @type {Map<string, string>} */
  const channels = new Map();
  if (fields.values.channels !== undefined && !isObject(fields.values.channels)) faults.push('channels: expected an object such as { "<channel>": "<name of a model>" }.');
  else for (const [channel, name] of Object.entries(fields.values.channels ?? {})) {
    const model = models.find(known => typeof name === "string" && known.name.toLowerCase() === name.toLowerCase());
    if (!/^[\w-]{1,64}$/.test(channel)) faults.push("channels: expected the identifiers of channels.");
    else if (!model) faults.push(`channels.${channel}: there is no model of this name in models.`);
    else channels.set(channel, model.name);
  }

  /** @type {Config} */
  const config = {
    models, channels,
    system: fields.take("system", "", text => (typeof text === "string" && text.length <= 20_000 ? text.trim() : undefined), "expected a text of at most 20,000 characters"),
    timeZone: fields.take("timeZone", "UTC", zone => {
      try { return new Intl.DateTimeFormat("en", { timeZone: zone }) && typeof zone === "string" ? zone : undefined; }
      catch { return undefined; }
    }, "unknown time zone, expected one like Europe/London or UTC"),
    // Node's own fetch gives up after five minutes without an answer.
    answerSeconds: fields.number("answerSeconds", 120, 10, 280),
    history: fields.numbers("history", { messages: 40, characters: 24_000, attachments: 4 },
      { messages: [1, 100], characters: [1000, 1_000_000], attachments: [0, 20] }),
    memory: fields.numbers("memory", { exchanges: 12, hours: 6 }, { exchanges: [0, 100], hours: [1, 720] }),
    limits: fields.numbers("limits",
      { memberPerMinute: 4, memberPerDay: 60, perMinute: 20, perDay: 500, tokensPerDay: 500_000, atOnce: 3, waiting: 5, answerCharacters: 8000 },
      { memberPerMinute: [1, 1000], memberPerDay: [1, 100_000], perMinute: [1, 1000], perDay: [1, 1_000_000], tokensPerDay: [1000, 1_000_000_000],
        atOnce: [1, 50], waiting: [0, 50], answerCharacters: [200, 100_000] }),
    texts: textsOf(fields.values.texts, faults)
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

const ownManifest = new URL("../stellarr.bot.json", import.meta.url);

/** The manifest beside the configuration, for a bot with a name of its own, or the one that comes with the code. @param {string} path */
function manifestFor(path) {
  const beside = join(dirname(path), "stellarr.bot.json");
  if (!existsSync(beside)) return readFileSync(ownManifest, "utf8");
  const text = readText(beside, "Manifest");
  parseJson(text, beside);
  return text;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ configFile?: string, trial?: boolean }} [options] `trial`: nothing is posted, so Stellarr is not asked for.
 * @returns {Settings}
 */
export function loadSettings(env, { configFile, trial = false } = {}) {
  /** @type {string[]} */
  const faults = [];
  /** Unraid passes a field left empty as an empty variable, which means the same as none. @param {string} name */
  const text = name => env[name]?.trim() || null;
  /** @param {string} name */
  const secret = name => {
    const direct = text(name);
    const file = text(`${name}_FILE`);
    if (direct && file) faults.push(`${name}: set either ${name} or ${name}_FILE, not both.`);
    let value = direct;
    if (file) {
      try {
        value = readText(file, `${name}_FILE`).trim() || null;
        if (value === null) faults.push(`${name}_FILE: the file ${file} is empty.`);
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        faults.push(...error.faults);
        return null;
      }
    }
    if (value !== null && /[^\x21-\x7e]/.test(value)) faults.push(`${name}: it has a space or a character outside ASCII in it, which no key has.`);
    return value === null ? null : new Secret(value);
  };

  const credential = trial ? null : secret("STELLARR_BOT_TOKEN");
  const instance = text("STELLARR_URL");
  const allowPlaintext = text("STELLARR_ALLOW_PLAINTEXT") === "true";
  if (!trial) {
    if (!credential && !text("STELLARR_BOT_TOKEN_FILE")) faults.push("STELLARR_BOT_TOKEN: missing. It is the credential that Cockpit → Bots shows once.");
    const wrong = instance ? instanceFault(instance, { allowPlaintext }) : "missing, for example https://chat.example.com.";
    if (wrong) faults.push(`STELLARR_URL: ${wrong}`);
  }

  const path = configFile ?? text("CONFIG_FILE") ?? "/config/config.json";
  /** @type {Config | null} */
  let config = null;
  /** @type {Record<string, Secret | null>} */
  const keys = {};
  let manifest = "";
  try {
    config = parseConfig(parseJson(readText(path, "Configuration"), path));
    manifest = manifestFor(path);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    faults.push(...error.faults);
  }
  for (const { name, keyVariable } of config?.models ?? []) {
    if (keyVariable === null || Object.hasOwn(keys, keyVariable)) continue;
    const before = faults.length;
    keys[keyVariable] = secret(keyVariable);
    if (!keys[keyVariable] && faults.length === before) faults.push(`${keyVariable}: missing, the model “${name}” needs this key.`);
  }

  const healthPort = Number(text("HEALTH_PORT") ?? 8377);
  if (!Number.isInteger(healthPort) || healthPort < 1 || healthPort > 65535) faults.push("HEALTH_PORT: expected the number of a port.");

  if (faults.length || !config) throw new ConfigError(faults);
  return { config, keys, credential, instance, allowPlaintext, dataDir: text("DATA_DIR") ?? "/data", healthPort, manifest };
}

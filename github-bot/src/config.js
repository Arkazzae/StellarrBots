// Choices come from one JSON file, credentials from the environment or from files named by it.
// Every fault is collected and named at once, and none of the messages repeats a value that could be a secret.
import { readFileSync } from "node:fs";
import { instanceFault, webhookAddress } from "./addresses.js";
import { Secret } from "./secret.js";
import { clockTime } from "./time.js";

/**
 * @typedef {"ci" | "pulls" | "issues" | "releases" | "security" | "push" | "stars"} Kind
 * @typedef {{ name: string, branches: string[], reports: Record<Kind, boolean> }} Repository
 * @typedef {object} Config
 * @property {Repository[]} repositories
 * @property {string} timeZone
 * @property {"bot" | "webhook"} delivery
 * @property {string | null} botChannel
 * @property {string[] | null} commandChannels Null leaves the choice to `createCommands`.
 * @property {number} requestsPerHour
 * @property {number} batchSeconds
 * @property {number} queueLimit
 * @property {number} starsAt Minute of the day.
 * @property {{ from: number, to: number } | null} quietHours Minutes of the day.
 *
 * @typedef {object} Settings
 * @property {Config} config
 * @property {{ github: Secret | null, webhook: Secret | null, bot: Secret | null }} secrets
 * @property {string | null} instance
 * @property {boolean} allowPlaintext
 * @property {string} dataDir
 * @property {string} githubApi
 * @property {number} healthPort
 */

/** @type {Record<Kind, boolean>} */
const usualReports = { ci: true, pulls: true, issues: true, releases: true, security: true, push: true, stars: false };

/** Below GitHub's own 60 an hour without a token, and a small part of the 5,000 with one. */
const usualBudget = { anonymous: 50, token: 600 };
const largestBudget = { anonymous: 55, token: 4000 };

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
}

/** @param {unknown} value @param {string} path @param {Record<Kind, boolean>} usual @param {string[]} faults */
function reportsOf(value, path, usual, faults) {
  if (value === undefined) return usual;
  const kinds = /** @type {Kind[]} */ (Object.keys(usualReports));
  const fields = new Fields(value, path, kinds, faults);
  return /** @type {Record<Kind, boolean>} */ (Object.fromEntries(kinds.map(kind =>
    [kind, fields.take(kind, usual[kind], on => (typeof on === "boolean" ? on : undefined), "expected true or false")])));
}

const repositoryName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

/** @param {unknown} name */
const isBranch = name => typeof name === "string" && name.length > 0 && name.length <= 200 && !/[\s\p{Cc}~^:?*[\\]|\.\.|^\/|\/$/u.test(name);

/** @param {unknown} value @param {Record<Kind, boolean>} usual @param {string[]} faults @returns {Repository[]} */
function repositoriesOf(value, usual, faults) {
  if (!Array.isArray(value) || value.length === 0) {
    faults.push('repositories: expected a list of at least one repository, for example [{ "name": "example/repo" }].');
    return [];
  }
  const seen = new Set();
  return value.map((item, index) => {
    const path = `repositories[${index}]`;
    const fields = new Fields(item, path, ["name", "branches", "reports"], faults);
    const name = fields.take("name", "", text => (typeof text === "string" && repositoryName.test(text) ? text : undefined),
      "expected a name in the form owner/repository");
    if (name === "" && fields.values.name === undefined) faults.push(`${path}.name: the name of the repository is missing.`);
    if (name !== "" && seen.has(name.toLowerCase())) faults.push(`${path}.name: this repository is on the list already.`);
    seen.add(name.toLowerCase());
    const branches = fields.take("branches", /** @type {string[]} */ ([]),
      list => (Array.isArray(list) && list.length <= 10 && list.every(isBranch) ? [...new Set(list)] : undefined),
      "expected a list of at most 10 names of branches");
    return { name, branches, reports: reportsOf(fields.values.reports, `${path}.reports`, usual, faults) };
  });
}

/**
 * @param {unknown} value The parsed file.
 * @param {{ token: boolean }} options
 * @returns {Config}
 */
export function parseConfig(value, { token }) {
  /** @type {string[]} */
  const faults = [];
  const fields = new Fields(value, "", ["repositories", "reports", "timeZone", "delivery", "botChannel", "commandChannels",
    "requestsPerHour", "batchSeconds", "queueLimit", "starsAt", "quietHours"], faults);
  const reports = reportsOf(fields.values.reports, "reports", usualReports, faults);
  const time = "expected a time in the form HH:MM";
  const asTime = (/** @type {unknown} */ text) => clockTime(text) ?? undefined;
  const isChannel = (/** @type {unknown} */ id) => typeof id === "string" && /^[\w-]{1,64}$/.test(id);
  const mode = token ? "token" : "anonymous";

  let quietHours = null;
  if (fields.values.quietHours !== undefined && fields.values.quietHours !== null) {
    const quiet = new Fields(fields.values.quietHours, "quietHours", ["from", "to"], faults);
    quietHours = { from: quiet.take("from", -1, asTime, time), to: quiet.take("to", -1, asTime, time) };
    if (quiet.values.from === undefined || quiet.values.to === undefined) faults.push("quietHours: both fields are needed, from and to.");
    else if (quietHours.from === quietHours.to && quietHours.from >= 0) faults.push("quietHours: from and to cannot be the same time.");
  }

  /** @type {Config} */
  const config = {
    repositories: repositoriesOf(fields.values.repositories, reports, faults),
    timeZone: fields.take("timeZone", "UTC", zone => {
      try { return new Intl.DateTimeFormat("en", { timeZone: zone }) && typeof zone === "string" ? zone : undefined; }
      catch { return undefined; }
    }, "unknown time zone, expected one like Europe/London or UTC"),
    delivery: fields.take("delivery", /** @type {"bot" | "webhook"} */ ("bot"),
      way => (way === "webhook" || way === "bot" ? way : undefined), 'expected "bot" or "webhook"'),
    botChannel: fields.take("botChannel", /** @type {string | null} */ (null),
      id => (isChannel(id) ? id : undefined), "expected the identifier of a channel"),
    commandChannels: fields.take("commandChannels", /** @type {string[] | null} */ (null),
      ids => (Array.isArray(ids) && ids.every(isChannel) ? ids : undefined), "expected a list of identifiers of channels"),
    requestsPerHour: fields.number("requestsPerHour", usualBudget[mode], 10, largestBudget[mode]),
    batchSeconds: fields.number("batchSeconds", 20, 0, 600),
    queueLimit: fields.number("queueLimit", 200, 10, 2000),
    starsAt: fields.take("starsAt", 9 * 60, asTime, time),
    quietHours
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
 * @param {{ configFile?: string, printing?: boolean }} [options] `printing`: nothing is delivered, so no way to deliver is asked for.
 * @returns {Settings}
 */
export function loadSettings(env, { configFile, printing = false } = {}) {
  /** @type {string[]} */
  const faults = [];
  /** Unraid passes a field left empty as an empty variable, which means the same as none. @param {string} name */
  const text = name => env[name]?.trim() || null;
  /** A file that is named but cannot be read is a fault of its own, so the credential does not count as missing too. @param {string} name */
  const named = name => Boolean(text(name) ?? text(`${name}_FILE`));
  /** @param {string} name */
  const secret = name => {
    const direct = text(name);
    const file = text(`${name}_FILE`);
    if (direct && file) faults.push(`${name}: set either ${name} or ${name}_FILE, not both.`);
    if (!file) return direct ? new Secret(direct) : null;
    try {
      const value = readText(file, `${name}_FILE`).trim();
      if (value === "") faults.push(`${name}_FILE: the file ${file} is empty.`);
      return value === "" ? null : new Secret(value);
    } catch (error) {
      if (error instanceof ConfigError) faults.push(...error.faults);
      else throw error;
      return null;
    }
  };

  const secrets = { github: secret("GITHUB_TOKEN"), webhook: secret("STELLARR_WEBHOOK_URL"), bot: secret("STELLARR_BOT_TOKEN") };
  const instance = text("STELLARR_URL");
  const allowPlaintext = text("STELLARR_ALLOW_PLAINTEXT") === "true";
  for (const [name, value] of /** @type {const} */ ([["GITHUB_TOKEN", secrets.github], ["STELLARR_BOT_TOKEN", secrets.bot]])) {
    if (value && /[^\x21-\x7e]/.test(value.reveal())) faults.push(`${name}: a token has no spaces and no characters outside ASCII.`);
  }
  if (secrets.webhook) {
    const address = webhookAddress(secrets.webhook.reveal(), { allowPlaintext });
    if ("fault" in address) faults.push(`STELLARR_WEBHOOK_URL: ${address.fault}`);
  }
  if (secrets.bot && !instance) faults.push("STELLARR_URL: needed together with STELLARR_BOT_TOKEN, for example https://chat.example.com.");
  const wrongInstance = instance && instanceFault(instance, { allowPlaintext });
  if (wrongInstance) faults.push(`STELLARR_URL: ${wrongInstance}`);

  const path = configFile ?? text("CONFIG_FILE") ?? "/config/config.json";
  /** @type {Config | null} */
  let config = null;
  try { config = parseConfig(parseJson(readText(path, "Configuration"), path), { token: secrets.github !== null }); }
  catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    faults.push(...error.faults);
  }
  if (!printing && config?.delivery === "bot") {
    if (!named("STELLARR_BOT_TOKEN")) faults.push('STELLARR_BOT_TOKEN: the bot needs its credential to post. Without one, use "delivery": "webhook" and STELLARR_WEBHOOK_URL.');
    if (secrets.webhook) faults.push('STELLARR_WEBHOOK_URL: used only with "delivery": "webhook" in the configuration. Add that, or leave the address out.');
  }
  if (!printing && config?.delivery === "webhook" && !named("STELLARR_WEBHOOK_URL") && !named("STELLARR_BOT_TOKEN"))
    faults.push("Nothing to run: set STELLARR_WEBHOOK_URL (reports), STELLARR_BOT_TOKEN (commands) or both.");

  // For the tests, which bring a GitHub of their own.
  const githubApi = text("GITHUB_API_URL") ?? "https://api.github.com";
  if (!/^https:\/\/[^/]+$|^http:\/\/127\.0\.0\.1:\d+$/.test(githubApi)) faults.push("GITHUB_API_URL: expected an https:// address without a path.");
  const healthPort = Number(text("HEALTH_PORT") ?? 8377);
  if (!Number.isInteger(healthPort) || healthPort < 1 || healthPort > 65535) faults.push("HEALTH_PORT: expected the number of a port.");

  if (faults.length || !config) throw new ConfigError(faults);
  return { config, secrets, instance, allowPlaintext, dataDir: text("DATA_DIR") ?? "/data", githubApi, healthPort };
}

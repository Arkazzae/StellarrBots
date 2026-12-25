import { withoutCredentials } from "./text.js";

/**
 * @typedef {object} Log
 * @property {(message: string, error?: unknown) => void} info
 * @property {(message: string, error?: unknown) => void} warn
 * @property {(message: string, error?: unknown) => void} error
 */

/** What went wrong, in one line: the message and, for a network fault, its code. @param {unknown} error */
export function reason(error) {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  const code = cause instanceof Error ? /** @type {NodeJS.ErrnoException} */ (cause).code ?? cause.message : null;
  return code ? `${error.message} (${code})` : error.message;
}

/**
 * One line per entry, on standard output. Nothing gets past `redact`, and a text from outside cannot start a line.
 * @param {{ redact: (text: string) => string, write?: (line: string) => void, now?: () => number }} options
 * @returns {Log}
 */
export function createLog({ redact, write = line => { process.stdout.write(line); }, now = Date.now }) {
  /** @param {string} level */
  const at = level => (/** @type {string} */ message, /** @type {unknown} */ error) => {
    const whole = error === undefined ? message : `${message}: ${reason(error)}`;
    const line = withoutCredentials(redact(whole)).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").slice(0, 1000);
    write(`${new Date(now()).toISOString()} ${level} ${line}\n`);
  };
  return { info: at("INFO "), warn: at("WARN "), error: at("ERROR") };
}

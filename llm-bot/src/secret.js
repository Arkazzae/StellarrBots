import { inspect } from "node:util";

const mask = "***";

/** A credential that cannot be printed, joined into a text or written as JSON by accident. */
export class Secret {
  #value;

  /** @param {string} value */
  constructor(value) { this.#value = value; }

  /** The one way to the value itself: for the request that needs it. */
  reveal() { return this.#value; }

  toString() { return mask; }
  toJSON() { return mask; }
  [inspect.custom]() { return mask; }
}

/**
 * Replaces every given secret in a text.
 * @param {(Secret | null | undefined)[]} secrets
 * @returns {(text: string) => string}
 */
export function redactor(secrets) {
  const values = new Set();
  for (const secret of secrets) {
    const value = secret?.reveal();
    if (!value || value.length < 6) continue;
    values.add(value);
    values.add(encodeURIComponent(value));
  }
  const longestFirst = [...values].sort((a, b) => b.length - a.length);
  return text => longestFirst.reduce((left, value) => left.replaceAll(value, mask), text);
}

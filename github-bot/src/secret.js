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
 * Replaces every given secret in a text. A webhook's address counts with its last segment alone,
 * which is the part that must not get out.
 * @param {(Secret | null | undefined)[]} secrets
 * @returns {(text: string) => string}
 */
export function redactor(secrets) {
  const values = new Set();
  for (const secret of secrets) {
    const value = secret?.reveal();
    if (!value) continue;
    const last = /\/api\/webhooks\/[^/]+\/([^/?#]+)/.exec(value)?.[1];
    for (const form of [value, last]) {
      if (!form || form.length < 6) continue;
      values.add(form);
      values.add(encodeURIComponent(form));
    }
  }
  const longestFirst = [...values].sort((a, b) => b.length - a.length);
  return text => longestFirst.reduce((left, value) => left.replaceAll(value, mask), text);
}

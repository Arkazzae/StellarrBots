// Reports wait here until they are in the channel. Several become one message, a message keeps its key over
// restarts, and an outage of Stellarr only delays it.
import { randomUUID } from "node:crypto";
import { repositoryName } from "./reports.js";
import { counted, messageLimit, shorten } from "./text.js";
import { hour, minute, quietUntil, second, stamp } from "./time.js";

/**
 * @typedef {import("./reports.js").Report} Report
 * @typedef {import("./store.js").State} State
 *
 * What became of one attempt to post a message.
 * - `delivered`: the message is in the channel, or an earlier attempt with the same key had put it there;
 * - `retry`: try the same text with the same key again, after `afterMs` when Stellarr named a time;
 * - `blocked`: the same, but somebody has to change something first;
 * - `refused`: this text will never be taken.
 * @typedef {{ result: "delivered" } | { result: "retry", why: string, afterMs?: number }
 *   | { result: "blocked", why: string } | { result: "refused", why: string }} Outcome
 *
 * One way to put a message into a channel. The key is the same for every attempt at one message.
 * @typedef {{ post(message: { text: string, key: string }): Promise<Outcome> }} Delivery
 */

/** Later than this, a report says when it happened. */
const lateAfter = 15 * minute;
/** Stellarr takes 30 messages a minute, from a bot and from a webhook. */
const betweenMessages = 2.1 * second;
const firstRetry = 2 * second;
const lastRetry = 5 * minute;
/** Something has to be changed by a person first, so asking often is no use. */
const blockedRetry = 15 * minute;

/**
 * Adds reports to the draft of a state. When there are too many, the oldest go and are counted.
 * @param {State} draft
 * @param {Report[]} reports
 * @param {{ limit: number, now: number }} context
 */
export function enqueue(draft, reports, { limit, now }) {
  const { outbox } = draft;
  outbox.reports.push(...reports.map(report => ({ ...report, queuedAt: now })));
  const over = outbox.reports.length - limit;
  if (over <= 0) return;
  outbox.reports.splice(0, over);
  outbox.leftOut += over;
}

/** @param {Report} report @param {number} now @param {string} timeZone */
function line({ text, link, at }, now, timeZone) {
  return [text, now - at > lateAfter ? `(${stamp(at, timeZone)})` : "", link ?? ""].filter(Boolean).join(" ");
}

/**
 * The first reports as one message, by repository, as many as fit.
 * @param {Report[]} reports
 * @param {{ leftOut: number, now: number, timeZone: string }} context
 * @returns {{ text: string, taken: number }}
 */
export function compose(reports, { leftOut, now, timeZone }) {
  /** @type {Map<string | null, string[]>} */
  const blocks = new Map([[null, []]]);
  if (leftOut > 0) {
    blocks.get(null)?.push(`${counted(leftOut, "older report was", "older reports were")} left out: more were waiting than the queue holds.`);
  }
  const whole = () => [...blocks].filter(([, lines]) => lines.length > 0)
    .map(([repo, lines]) => [...(repo === null ? [] : [`**${repositoryName(repo)}**`]), ...lines].join("\n")).join("\n\n");

  let text = whole();
  let taken = 0;
  for (const report of reports) {
    const lines = blocks.get(report.repo) ?? [];
    blocks.set(report.repo, lines);
    lines.push(line(report, now, timeZone));
    const longer = whole();
    if (longer.length > messageLimit) {
      if (text !== "") break;
      // One report too long for a message of its own: no text here is, but nothing may stop the queue.
      return { text: shorten(longer, messageLimit), taken: 1 };
    }
    text = longer;
    taken++;
  }
  return { text, taken };
}

export class Outbox {
  #nextPost = 0;
  /** @type {string | null} The key of a message that is in the channel although the state does not say so yet. */
  #posted = null;

  /**
   * @param {object} options
   * @param {import("./store.js").Store} options.store
   * @param {Delivery} options.delivery
   * @param {import("./config.js").Config} options.config
   * @param {import("./health.js").Health} options.health
   * @param {import("./log.js").Log} options.log
   * @param {() => number} [options.now]
   */
  constructor({ store, delivery, config, health, log, now = Date.now }) {
    this.store = store;
    this.delivery = delivery;
    this.config = config;
    this.health = health;
    this.log = log;
    this.now = now;
  }

  /** Whatever a message waits for may be there now, so the next step tries it at once. */
  hurry() { this.#nextPost = 0; }

  /** When the reports that wait may become a message, or null when none wait. */
  #ready() {
    const { reports, leftOut } = this.store.state.outbox;
    if (reports.length === 0 && leftOut === 0) return null;
    const ready = reports.length > 0 ? reports[0].queuedAt + this.config.batchSeconds * second : this.now();
    return quietUntil(Math.max(ready, this.now()), this.config.quietHours, this.config.timeZone) ?? ready;
  }

  /**
   * One step: makes a message, or tries to post the one there is.
   * @returns {Promise<number>} When to come back; Infinity when only a new report changes anything.
   */
  async step() {
    const now = this.now();
    const { message } = this.store.state.outbox;
    if (message) {
      if (this.#nextPost > now) return this.#nextPost;
      // A message that may already be in the channel goes on at once, before Stellarr forgets its key.
      const quiet = message.attempts === 0 ? quietUntil(now, this.config.quietHours, this.config.timeZone) : null;
      return quiet ?? this.#post(message);
    }
    const ready = this.#ready();
    if (ready === null) return Infinity;
    if (ready > now) return ready;
    await this.store.update(draft => {
      const { outbox } = draft;
      const { text, taken } = compose(outbox.reports, { leftOut: outbox.leftOut, now, timeZone: this.config.timeZone });
      // Stored together with the text before the first attempt, so every attempt, also one after a restart, has it.
      outbox.message = { key: `github-${randomUUID()}`, text, attempts: 0 };
      outbox.reports.splice(0, taken);
      outbox.leftOut = 0;
    });
    return now;
  }

  /** @param {import("./store.js").Message} message @returns {Promise<number>} */
  async #post({ key, text, attempts }) {
    if (this.#posted !== key) {
      // Written before the request, so that a restart in the middle knows the message may be there.
      await this.store.update(draft => { if (draft.outbox.message) draft.outbox.message.attempts++; });
      const outcome = await this.delivery.post({ key, text });
      const now = this.now();
      if (outcome.result === "retry" || outcome.result === "blocked") {
        const blocked = outcome.result === "blocked";
        const wait = blocked ? blockedRetry : outcome.afterMs ?? Math.min(firstRetry * 2 ** Math.min(attempts, 20), lastRetry);
        this.#nextPost = now + Math.min(wait, hour);
        if (blocked) this.health.trouble("delivery", outcome.why);
        this.log.warn(`A message waits: ${outcome.why}. Next attempt in ${Math.round(wait / second)} s`);
        return this.#nextPost;
      }
      this.#posted = key;
      this.#nextPost = now + betweenMessages;
      this.health.fine("delivery");
      if (outcome.result === "refused") this.log.error(`A message is lost: ${outcome.why}`);
      else this.log.info(`Posted a message (${text.length} characters)`);
    }
    await this.store.update(draft => { if (draft.outbox.message?.key === key) draft.outbox.message = null; });
    return this.#nextPost;
  }
}

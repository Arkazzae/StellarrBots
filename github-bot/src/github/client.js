// The one place that talks to GitHub: conditional requests, the limits GitHub announces and our own budget.
import { hour, minute, second } from "../time.js";

/**
 * - `limited`: not now, `until` says when; nothing is wrong with the request;
 * - `unavailable`: GitHub or the network does not answer as it should;
 * - `hidden`: this token (or nobody) may not see it, or it does not exist or is switched off;
 * - `token`: GitHub refuses the token itself.
 * @typedef {"limited" | "unavailable" | "hidden" | "token"} Trouble
 */
export class GitHubError extends Error {
  /** @param {Trouble} trouble @param {string} message @param {{ until?: number, status?: number, cause?: unknown }} [more] */
  constructor(trouble, message, { until = 0, status = 0, cause } = {}) {
    super(message, { cause });
    this.name = "GitHubError";
    this.trouble = trouble;
    this.until = until;
    this.status = status;
  }
}

/**
 * A question to GitHub: where to ask and how to read the answer. `read` keeps only what the bot uses.
 * @template T
 * @typedef {{ path: string, read: (body: any) => T }} Query
 */

/**
 * @template T
 * @typedef {{ value: T | undefined, changed: boolean, etag: string | null, serverTime: number, waitMs: number }} Answer
 * `value` is absent after a 304. `waitMs` is GitHub's X-Poll-Interval, 0 without one.
 */

const largestBody = 20 * 1024 * 1024;

/** @param {Response} response */
async function bodyOf(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > largestBody) throw new GitHubError("unavailable", "GitHub's answer is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export class GitHub {
  #token;
  #pausedUntil = 0;
  #secondaryLimits = 0;

  /**
   * @param {object} options
   * @param {import("../secret.js").Secret | null} options.token
   * @param {import("./budget.js").Budget} options.budget
   * @param {import("../log.js").Log} options.log
   * @param {string} [options.api]
   * @param {() => number} [options.now]
   * @param {number} [options.timeoutMs]
   * @param {(at: number) => void} [options.onTokenExpiry] Told when GitHub says until when the token works.
   */
  constructor({ token, budget, log, api = "https://api.github.com", now = Date.now, timeoutMs = 20 * second, onTokenExpiry = () => {} }) {
    this.#token = token;
    this.budget = budget;
    this.log = log;
    this.api = api;
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.onTokenExpiry = onTokenExpiry;
    /** Requests sent since the start. */
    this.requests = 0;
  }

  get anonymous() { return this.#token === null; }

  /**
   * @template T
   * @param {Query<T>} query
   * @param {{ etag?: string | null, command?: boolean, signal?: AbortSignal }} [options]
   * @returns {Promise<Answer<T>>}
   */
  async get(query, { etag = null, command = false, signal } = {}) {
    let url = this.api + query.path;
    for (let hops = 0; ; hops++) {
      const response = await this.#send(url, etag, command, signal);
      const { status, headers } = response;
      if ([301, 302, 307, 308].includes(status) && hops < 2) {
        // A renamed repository. The token goes to the same host only.
        await response.body?.cancel();
        const next = new URL(headers.get("location") ?? "", url);
        if (next.origin !== new URL(this.api).origin) throw new GitHubError("hidden", "GitHub redirected to another host", { status });
        url = next.href;
        continue;
      }
      const answer = {
        etag: headers.get("etag") ?? etag,
        serverTime: Date.parse(headers.get("date") ?? "") || this.now(),
        waitMs: (Number(headers.get("x-poll-interval")) || 0) * second
      };
      if (status === 304) {
        await response.body?.cancel();
        return { ...answer, value: undefined, changed: false };
      }
      let text;
      try { text = await bodyOf(response); }
      catch (error) {
        if (error instanceof GitHubError) throw error;
        throw new GitHubError("unavailable", "the connection to GitHub was cut", { cause: error });
      }
      if (status !== 200) throw this.#refusal(status, headers, text);
      try { return { ...answer, value: query.read(JSON.parse(text)), changed: true }; }
      catch (error) { throw new GitHubError("unavailable", "unexpected answer from GitHub", { status, cause: error }); }
    }
  }

  /** @param {string} url @param {string | null} etag @param {boolean} command @param {AbortSignal | undefined} signal */
  async #send(url, etag, command, signal) {
    if (this.#pausedUntil > this.now()) throw new GitHubError("limited", "GitHub asked to wait", { until: this.#pausedUntil });
    const free = this.budget.take(command);
    if (free !== null) throw new GitHubError("limited", "the budget of requests for this hour is used up", { until: free });
    this.requests++;
    /** @type {Record<string, string>} */
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "StellarrBots/github-bot"
    };
    if (this.#token) headers.Authorization = `Bearer ${this.#token.reveal()}`;
    if (etag) headers["If-None-Match"] = etag;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    let response;
    try {
      response = await fetch(url, { headers, redirect: "manual", signal: signal ? AbortSignal.any([timeout, signal]) : timeout });
    } catch (error) {
      throw new GitHubError("unavailable", "GitHub does not answer", { cause: error });
    }
    this.#heed(response);
    return response;
  }

  /** What every answer says about the hour that is left and about the token. @param {Response} response */
  #heed({ status, headers }) {
    if (status < 400) this.#secondaryLimits = 0;
    const limit = Number(headers.get("x-ratelimit-limit"));
    const left = headers.get("x-ratelimit-remaining");
    // The account's limit is shared with everything else that uses it, so the last part of it is left alone.
    const reserve = limit >= 1000 ? limit / 50 : 1;
    if (left !== null && Number(left) <= reserve) this.#pauseUntilReset(headers);
    const expiry = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) (?:UTC|\+0000)$/.exec(headers.get("github-authentication-token-expiration") ?? "");
    if (expiry) this.onTokenExpiry(Date.parse(`${expiry[1]}T${expiry[2]}Z`));
  }

  /** @param {Headers} headers */
  #pauseUntilReset(headers) {
    const reset = Number(headers.get("x-ratelimit-reset")) * second;
    if (!reset) return false;
    // Measured on GitHub's clock, because ours may be wrong. A limit lasts an hour at most.
    const wait = reset - (Date.parse(headers.get("date") ?? "") || this.now()) + second;
    this.#pause(Math.min(Math.max(wait, second), hour));
    return true;
  }

  /** @param {number} ms */
  #pause(ms) {
    const until = this.now() + ms;
    if (until <= this.#pausedUntil) return;
    this.#pausedUntil = until;
    if (ms > 5 * second) this.log.warn(`GitHub limits the requests: the next one goes at ${new Date(until).toISOString()}`);
  }

  /** @param {number} status @param {Headers} headers @param {string} text */
  #refusal(status, headers, text) {
    if (status === 429 || (status === 403 && (headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(text)))) {
      const seconds = Number(headers.get("retry-after"));
      if (seconds > 0) this.#pause(Math.min(seconds * second, hour));
      else if (headers.get("x-ratelimit-remaining") !== "0" || !this.#pauseUntilReset(headers))
        // A secondary limit without a time: a minute, then twice as long each time.
        this.#pause(Math.min(minute * 2 ** this.#secondaryLimits++, hour));
      return new GitHubError("limited", "GitHub limits the number of requests", { status, until: this.#pausedUntil });
    }
    if (status === 401) return new GitHubError("token", "GitHub refuses the token (HTTP 401): it has expired or was revoked", { status });
    if (status >= 500 || status === 408) return new GitHubError("unavailable", `GitHub is in trouble (HTTP ${status})`, { status });
    return new GitHubError("hidden", `GitHub answers with HTTP ${status}`, { status });
  }
}

/**
 * The answers of the last minutes, shared by the reports and the commands: a command about something the reports
 * have just read costs nothing, and one asked during an outage shows what was last known.
 */
export class Reader {
  /** @type {Map<string, { value: unknown, etag: string | null, at: number }>} */
  #known = new Map();

  /** @param {GitHub} github */
  constructor(github) { this.github = github; }

  /** For the reports. @template T @param {Query<T>} query @param {string | null | undefined} etag */
  async poll(query, etag) {
    const answer = await this.github.get(query, { etag });
    const known = this.#known.get(query.path);
    if (answer.changed) this.#keep(query.path, answer.value, answer.etag);
    else if (known && known.etag === etag) known.at = this.github.now();
    return answer;
  }

  /**
   * For the commands: at most `maxAge` old, or older when GitHub gives nothing newer.
   * @template T
   * @param {Query<T>} query
   * @param {number} maxAge
   * @param {AbortSignal} [signal]
   * @returns {Promise<{ value: T, at: number }>}
   */
  async recent(query, maxAge, signal) {
    const known = /** @type {{ value: T, etag: string | null, at: number } | undefined} */ (this.#known.get(query.path));
    if (known && this.github.now() - known.at < maxAge) return known;
    try {
      const answer = await this.github.get(query, { etag: known?.etag, command: true, signal });
      return this.#keep(query.path, answer.changed || !known ? /** @type {T} */ (answer.value) : known.value, answer.etag);
    } catch (error) {
      if (known && error instanceof GitHubError && error.trouble !== "hidden") return known;
      throw error;
    }
  }

  /** @template T @param {string} path @param {T} value @param {string | null} etag */
  #keep(path, value, etag) {
    const entry = { value, etag, at: this.github.now() };
    this.#known.delete(path);
    this.#known.set(path, entry);
    if (this.#known.size > 200) this.#known.delete(/** @type {string} */ (this.#known.keys().next().value));
    return entry;
  }
}

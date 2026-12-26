// Fetches what a member's link leads to. Every address on the way is checked, also after a redirect, and there is a
// limit for the time, for the size and for the number of redirects.
import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { Refusal } from "../refusal.js";
import { inTime } from "../streams.js";
import { Guard } from "./guard.js";

const redirects = 5;
const tries = 4;
const secondsToAnswer = 15;
const secondsOfSilence = 25;

const name = "music-bot/1.0 (a bot for Stellarr; https://github.com/Arkazzae/StellarrBots)";

/**
 * What may still be fetched for one track, in bytes. A stream in many files shares one.
 * @typedef {{ left: number }} Budget
 *
 * @typedef {object} Found
 * @property {URL} url Where the redirects ended.
 * @property {string} type The content type without its parameters.
 * @property {number | null} length In bytes.
 * @property {string | null} station The name a radio station gives itself.
 * @property {Readable} body
 */

export class Download {
  #guard;
  #most;

  /** @param {{ trustedHosts: string[], maxMegabytes: number, lookup?: import("./guard.js").Lookup }} options */
  constructor({ trustedHosts, maxMegabytes, lookup }) {
    this.#guard = new Guard(trustedHosts, lookup);
    this.#most = maxMegabytes * 1024 * 1024;
  }

  /** @returns {Budget} */
  budget() { return { left: this.#most }; }

  /**
   * @param {string | URL} address
   * @param {{ signal: AbortSignal, budget?: Budget }} options
   * @returns {Promise<Found>}
   */
  async open(address, { signal, budget = this.budget() }) {
    let url = new URL(address);
    for (let hop = 0; hop <= redirects; hop++) {
      const response = await this.#request(url, { signal });
      const { statusCode: status = 0, headers } = response;
      if (status >= 300 && status < 400 && headers.location) {
        response.destroy();
        if (!URL.canParse(headers.location, url.href)) break;
        url = new URL(headers.location, url);
        continue;
      }
      if (status !== 200) {
        response.destroy();
        throw new Refusal(status === 404 || status === 410 ? "There is nothing behind this link." : `The server behind this link answered ${status}.`);
      }
      const length = /^\d{1,15}$/.test(headers["content-length"] ?? "") ? Number(headers["content-length"]) : null;
      if (length !== null && length > budget.left) {
        response.destroy();
        throw this.#tooLarge();
      }
      const body = Readable.from(this.#body(response, url, { length, ranges: headers["accept-ranges"] === "bytes", budget, signal }), { objectMode: false });
      // The connection would otherwise wait for somebody to read it, also when nobody ever does.
      body.once("close", () => response.destroy());
      return {
        url, length, body, type: (headers["content-type"] ?? "").split(";")[0].trim().toLowerCase(),
        station: [headers["icy-name"]].flat()[0]?.trim() || null
      };
    }
    throw new Refusal("This link is passed on too many times.");
  }

  /**
   * A small text, such as a playlist.
   * @param {Found} found
   */
  async text({ body }) {
    const parts = [];
    let size = 0;
    for await (const part of body) {
      size += part.length;
      if (size > 1024 * 1024) throw new Refusal("The playlist behind this link is too long.");
      parts.push(part);
    }
    return Buffer.concat(parts).toString("utf8").replace(/^\ufeff/, "");
  }

  #tooLarge() { return new Refusal(`This is larger than ${Math.round(this.#most / 1024 / 1024)} MB, which is the most I fetch for a track.`); }

  /**
   * @param {URL} url
   * @param {{ signal: AbortSignal, from?: number }} options
   * @returns {Promise<http.IncomingMessage>}
   */
  #request(url, { signal, from }) {
    this.#guard.check(url);
    const headers = { "User-Agent": name, Accept: "*/*", "Accept-Encoding": "identity", ...(from === undefined ? {} : { Range: `bytes=${from}-` }) };
    return new Promise((resolve, reject) => {
      // No agent: a connection is never shared with a request that was checked under another name.
      const request = (url.protocol === "https:" ? https : http).get(url, { agent: false, signal, headers, lookup: this.#guard.lookup(url) });
      const timer = setTimeout(() => request.destroy(new Refusal("The server behind this link does not answer.")), secondsToAnswer * 1000);
      request.on("response", response => { clearTimeout(timer); resolve(response); });
      request.on("error", error => {
        clearTimeout(timer);
        reject(error instanceof Refusal || signal.aborted ? error : new Refusal("I cannot reach the server behind this link.", { cause: error }));
      });
    });
  }

  /**
   * The bytes of the answer. When the connection breaks and the server can go on from the middle, the bot asks for the rest.
   * @param {http.IncomingMessage} first
   * @param {URL} url
   * @param {{ length: number | null, ranges: boolean, budget: Budget, signal: AbortSignal }} options
   */
  async *#body(first, url, { length, ranges, budget, signal }) {
    const late = () => new Error(`nothing arrived for ${secondsOfSilence} seconds`);
    let response = first;
    let got = 0;
    for (let attempt = 1; ; attempt++) {
      /** @type {unknown} */
      let cause = new Error("the connection was closed before the end");
      try {
        for await (const part of inTime(response, { first: secondsOfSilence, next: secondsOfSilence, late })) {
          got += part.length;
          budget.left -= part.length;
          if (budget.left < 0) throw this.#tooLarge();
          yield part;
        }
        if (length === null ? response.complete : got >= length) return;
      } catch (error) {
        if (signal.aborted || error instanceof Refusal) throw error;
        cause = error;
      } finally { response.destroy(); }
      if (!ranges || length === null || attempt === tries) throw cause;
      response = await this.#request(url, { signal, from: got });
      if (response.statusCode !== 206 || !response.headers["content-range"]?.startsWith(`bytes ${got}-`)) {
        response.destroy();
        throw cause;
      }
    }
  }
}

// ffmpeg makes a track in seconds, and Stellarr would take ten seconds of it ahead. The bot sends only two seconds
// ahead: enough for a hiccup of the network, and little enough that a new volume is heard soon.
import { setTimeout as delay } from "node:timers/promises";

/** Seconds, and a sleep that a signal can end. The tests bring a clock that runs faster. */
export const realClock = {
  now: () => performance.now() / 1000,
  /** @param {number} seconds @param {AbortSignal} [signal] */
  sleep: async (seconds, signal) => { await delay(seconds * 1000, undefined, { signal }).catch(() => {}); }
};

/** @typedef {typeof realClock} Clock */

const lead = 2;

/** After a wait this much is missing again, so the loop wakes ten times a second and not for every block. */
const step = 0.1;

export class Pace {
  #sent = 0;
  /** When the first second was heard. */
  #start;
  /** @type {number | null} */
  #pausedAt = null;
  #resumed = () => {};

  /** @param {Clock} clock */
  constructor(clock) {
    this.clock = clock;
    this.#start = clock.now();
  }

  /** The seconds that were sent so far. */
  get sent() { return this.#sent; }

  /** The seconds that the listeners have heard. */
  get heard() { return Math.min(this.#sent, (this.#pausedAt ?? this.clock.now()) - this.#start); }

  /** @param {number} seconds */
  send(seconds) { this.#sent += seconds; }

  /** Resolves when it is time to send more, or when the signal ends the playing. @param {AbortSignal} signal */
  async turn(signal) {
    while (!signal.aborted) {
      if (this.#pausedAt !== null) {
        await new Promise(resolve => {
          this.#resumed = () => { signal.removeEventListener("abort", this.#resumed); resolve(undefined); };
          signal.addEventListener("abort", this.#resumed, { once: true });
        });
        continue;
      }
      const ahead = this.#sent - (this.clock.now() - this.#start);
      // The sound came too late and there was silence. The time goes on from here, or the bot would try to catch up.
      if (ahead < 0) this.#start = this.clock.now() - this.#sent;
      if (ahead < lead) return;
      await this.clock.sleep(ahead - lead + step, signal);
    }
  }

  pause() { this.#pausedAt ??= this.clock.now(); }

  resume() {
    if (this.#pausedAt === null) return;
    this.#start += this.clock.now() - this.#pausedAt;
    this.#pausedAt = null;
    this.#resumed();
  }
}

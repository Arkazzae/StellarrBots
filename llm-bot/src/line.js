// Who waits for whom: in one channel one question after the other, so that the second can build on the first answer,
// and only so many at the same time in all channels together.
import { Declined } from "./declined.js";
import { unless } from "./time.js";

export class Line {
  /** The number of questions in each channel, with the end of the last one. @type {Map<string, { count: number, last: Promise<unknown> }>} */
  #places = new Map();
  #running = 0;
  /** @type {(() => void)[]} */
  #waiting = [];

  /** @param {{ atOnce: number, waiting: number }} limits */
  constructor({ atOnce, waiting }) {
    this.atOnce = atOnce;
    this.most = waiting + 1;
  }

  /**
   * @template T
   * @param {string} place
   * @param {AbortSignal} signal Ends the waiting, and is up to `job` once that has begun.
   * @param {() => Promise<T>} job
   * @returns {Promise<T>}
   */
  async run(place, signal, job) {
    const line = this.#places.get(place) ?? { count: 0, last: Promise.resolve() };
    if (line.count >= this.most) throw new Declined("Several questions are waiting in this channel already. Try again in a moment.");
    line.count++;
    this.#places.set(place, line);
    const before = line.last;
    const mine = (async () => {
      await unless(before, signal);
      await this.#enter(signal);
      try { return await job(); }
      finally { this.#leave(); }
    })();
    // Whoever comes next waits for both, even when this one gives up early.
    line.last = Promise.allSettled([before, mine]);
    try { return await mine; }
    finally { if (--line.count === 0) this.#places.delete(place); }
  }

  /** @param {AbortSignal} signal */
  #enter(signal) {
    if (this.#running < this.atOnce) {
      this.#running++;
      return;
    }
    return new Promise((resolve, reject) => {
      const enter = () => { signal.removeEventListener("abort", stop); resolve(undefined); };
      const stop = () => { this.#waiting.splice(this.#waiting.indexOf(enter), 1); reject(signal.reason); };
      this.#waiting.push(enter);
      signal.addEventListener("abort", stop, { once: true });
    });
  }

  /** The place goes straight to the next one, if there is one. */
  #leave() {
    const next = this.#waiting.shift();
    if (next) next();
    else this.#running--;
  }
}

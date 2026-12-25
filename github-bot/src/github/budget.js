import { hour, minute } from "../time.js";

/**
 * Requests to GitHub in the last hour, counted by the minute so that the count fits in the state file and a
 * restart does not start a new hour. Commands may use a part of the hour that the reports leave alone.
 */
export class Budget {
  /**
   * @param {{ perHour: number, forCommands?: number, used?: Record<string, number>, now?: () => number }} options
   */
  constructor({ perHour, forCommands = Math.max(5, Math.floor(perHour / 10)), used = {}, now = Date.now }) {
    this.perHour = perHour;
    this.forReports = perHour - forCommands;
    this.now = now;
    /** @type {Record<string, number>} */
    this.used = { ...used };
  }

  spent() {
    const oldest = Math.floor((this.now() - hour) / minute);
    let sum = 0;
    for (const [at, count] of Object.entries(this.used)) {
      if (Number(at) < oldest) delete this.used[at];
      else sum += count;
    }
    return sum;
  }

  /**
   * Takes one request out of the hour, or says when the next one is free.
   * @param {boolean} command
   * @returns {number | null} The time to wait for, or null when the request may go.
   */
  take(command) {
    if (this.spent() < (command ? this.perHour : this.forReports)) {
      const at = String(Math.floor(this.now() / minute));
      this.used[at] = (this.used[at] ?? 0) + 1;
      return null;
    }
    const first = Math.min(...Object.keys(this.used).map(Number));
    return (first + 1) * minute + hour;
  }
}

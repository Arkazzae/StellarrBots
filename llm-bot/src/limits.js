// How much the bot may be used: by one member, by all together, and in tokens, which are what costs money.
import { Declined } from "./declined.js";
import { local, minute } from "./time.js";

export class Limits {
  /** When each member asked in the last minute. @type {Map<string, number[]>} */
  #recent = new Map();

  /**
   * @param {import("./config.js").Config} config
   * @param {{ store: import("./store.js").Store, now?: () => number }} options
   */
  constructor({ limits, timeZone }, { store, now = Date.now }) {
    this.limits = limits;
    this.timeZone = timeZone;
    this.store = store;
    this.now = now;
  }

  /** The counts of today, with new ones when a day has begun. @param {import("./store.js").State} state */
  #today(state) {
    const { day } = local(this.now(), this.timeZone);
    return state.usage.day === day ? state.usage : { day, requests: 0, tokens: 0, members: {} };
  }

  /** Counts one question, or refuses it. @param {string} member */
  async take(member) {
    const { memberPerMinute, memberPerDay, perMinute, perDay, tokensPerDay } = this.limits;
    const now = this.now();
    for (const [who, times] of this.#recent) {
      const left = times.filter(at => now - at < minute);
      if (left.length) this.#recent.set(who, left);
      else this.#recent.delete(who);
    }
    const mine = this.#recent.get(member) ?? [];
    const all = [...this.#recent.values()].flat();
    /** @param {number[]} times @param {number} most */
    const wait = (times, most) => Math.ceil((times.toSorted((a, b) => a - b)[times.length - most] + minute - now) / 1000);
    if (mine.length >= memberPerMinute) throw new Declined(`That was a lot of questions. Try again in ${wait(mine, memberPerMinute)} s.`);
    if (all.length >= perMinute) throw new Declined(`Many people are asking right now. Try again in ${wait(all, perMinute)} s.`);

    const today = this.#today(this.store.state);
    if ((today.members[member] ?? 0) >= memberPerDay) throw new Declined("You have used up your questions for today. New ones come at midnight.");
    if (today.requests >= perDay || today.tokens >= tokensPerDay) throw new Declined("Today's budget for answers is used up. It starts anew at midnight.");

    this.#recent.set(member, [...mine, now]);
    await this.store.update(state => {
      state.usage = this.#today(state);
      state.usage.requests++;
      state.usage.members[member] = (state.usage.members[member] ?? 0) + 1;
    });
  }

  /** @param {number} tokens */
  spend(tokens) {
    return this.store.update(state => {
      state.usage = this.#today(state);
      state.usage.tokens += tokens;
    });
  }
}

// What the bot remembers by itself: the questions of /ask and their answers, in each channel, for a few hours. It is
// used only where the bot cannot read the channel. Where it can, only the time of /ask-reset is kept.
import { hour } from "./time.js";

/** What one channel may take up, so that long answers do not fill the disk. */
const mostCharacters = 40_000;
const mostChannels = 500;

export class Memory {
  /**
   * @param {import("./config.js").Config} config
   * @param {{ store: import("./store.js").Store, now?: () => number }} options
   */
  constructor({ memory }, { store, now = Date.now }) {
    this.exchanges = memory.exchanges;
    this.age = memory.hours * hour;
    this.store = store;
    this.now = now;
  }

  /** From when on messages count in a channel. @param {string} place */
  since(place) { return this.store.state.channels[place]?.since ?? 0; }

  /**
   * The remembered exchanges as messages. A member is "Member 1", because Stellarr tells no names with a command.
   * @param {string} place
   * @param {{ actor: string, question: string }} asked What is asked now, which becomes the last message.
   * @returns {import("./transcript.js").Entry[]}
   */
  entries(place, { actor, question }) {
    const past = (this.store.state.channels[place]?.exchanges ?? []).filter(({ at }) => this.now() - at < this.age);
    const people = [...new Set([...past.map(exchange => exchange.actor), actor])];
    const member = (/** @type {string} */ who) => ({ kind: /** @type {const} */ ("member"), name: `Member ${people.indexOf(who) + 1}`, handle: null });
    return [
      ...past.flatMap(({ at, actor: who, question: text, answer }, index) => [
        { id: `${index}`, at, text, ...member(who) },
        { id: `${index}a`, at, text: answer, kind: /** @type {const} */ ("self"), name: "", handle: null }
      ]),
      { id: "now", at: this.now(), text: question, ...member(actor) }
    ];
  }

  /** @param {string} place @param {Omit<import("./store.js").Exchange, "at">} exchange */
  async remember(place, exchange) {
    if (this.exchanges === 0) return;
    await this.store.update(state => {
      const channel = state.channels[place] ??= { since: 0, exchanges: [] };
      channel.exchanges = [...channel.exchanges, { at: this.now(), ...exchange }].slice(-this.exchanges);
      const length = () => channel.exchanges.reduce((sum, { question, answer }) => sum + question.length + answer.length, 0);
      while (channel.exchanges.length > 1 && length() > mostCharacters) channel.exchanges.shift();
      this.#tidy(state);
    });
  }

  /** Forgets what was said in a channel until now. @param {string} place */
  forget(place) {
    return this.store.update(state => {
      state.channels[place] = { since: this.now(), exchanges: [] };
      this.#tidy(state);
    });
  }

  /** Removes what is too old, from the disk as well. */
  async sweep() {
    const old = Object.values(this.store.state.channels).some(({ exchanges }) => exchanges.some(({ at }) => this.now() - at >= this.age));
    if (old) await this.store.update(state => { this.#tidy(state); });
  }

  /** @param {import("./store.js").State} state */
  #tidy(state) {
    for (const channel of Object.values(state.channels)) channel.exchanges = channel.exchanges.filter(({ at }) => this.now() - at < this.age);
    const latest = (/** @type {import("./store.js").ChannelMemory} */ { since, exchanges }) => Math.max(since, exchanges.at(-1)?.at ?? 0);
    const left = Object.entries(state.channels).filter(([, channel]) => latest(channel) > 0);
    state.channels = Object.fromEntries(left.sort(([, a], [, b]) => latest(b) - latest(a)).slice(0, mostChannels));
  }
}

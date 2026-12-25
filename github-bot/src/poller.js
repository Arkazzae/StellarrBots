// Asks GitHub about every repository in turn, one request at a time, and turns the answers into reports.
import { GitHubError } from "./github/client.js";
import { queries } from "./github/queries.js";
import { enqueue } from "./outbox.js";
import { alertNames, branchName, reportsOf, runName } from "./reports.js";
import { sourcesOf } from "./sources/index.js";
import { hour, local, minute, second, stamp } from "./time.js";

/**
 * @typedef {import("./store.js").State} State
 * @typedef {import("./store.js").RepositoryState} RepositoryState
 *
 * @typedef {object} Task One question that is asked over and over.
 * @property {string} id
 * @property {import("./config.js").Repository} repository
 * @property {number} every
 * @property {number} due
 * @property {number} failures In a row.
 * @property {"never" | "fine" | "hidden"} known How the last conclusive answer went.
 * @property {(now: number) => Promise<{ change: (state: RepositoryState) => void, events: import("./reports.js").Event[], waitMs?: number }>} ask
 */

const infoEvery = 6 * hour;
/** The budget is not planned to its end: pages, commits and lookups come on top of the regular questions. */
const plannedShare = 0.85;
const warnBeforeExpiry = 7 * 24 * hour;

/** @returns {RepositoryState} */
const unknownRepository = () => ({ info: null, sources: {}, announced: "no", stars: null });

export class Poller {
  /** @type {Task[]} */
  #tasks = [];
  #stretch = 1;
  #pausedUntil = 0;
  #expiry = 0;

  /**
   * @param {object} options
   * @param {import("./store.js").Store} options.store
   * @param {import("./github/client.js").Reader} options.reader
   * @param {import("./config.js").Config} options.config
   * @param {import("./health.js").Health} options.health
   * @param {import("./log.js").Log} options.log
   * @param {() => void} [options.onReports] Called when new reports wait.
   * @param {() => number} [options.now]
   * @param {number} [options.cutoff] On a first look at a repository, what is younger than this is news already.
   */
  constructor({ store, reader, config, health, log, onReports = () => {}, now = Date.now, cutoff = Infinity }) {
    this.store = store;
    this.reader = reader;
    this.config = config;
    this.health = health;
    this.log = log;
    this.onReports = onReports;
    this.now = now;
    this.cutoff = cutoff;
  }

  /** Drops what is no longer watched, so that watching it again later starts afresh, and plans the first round. */
  async start() {
    await this.store.update(draft => {
      const names = new Set(this.config.repositories.map(({ name }) => name));
      for (const name of Object.keys(draft.repositories)) if (!names.has(name)) delete draft.repositories[name];
      for (const name of names) draft.repositories[name] ??= unknownRepository();
    });
    for (const repository of this.config.repositories) {
      this.#tasks.push(this.#infoTask(repository));
      await this.#planSources(repository);
    }
    this.#spread();
  }

  /** @param {string} name */
  #state(name) { return this.store.state.repositories[name] ?? unknownRepository(); }

  /** The repository itself: its default branch, which everything else starts from, and its stars. @param {import("./config.js").Repository} repository @returns {Task} */
  #infoTask(repository) {
    return {
      id: "info", repository, every: infoEvery, due: 0, failures: 0, known: "never",
      ask: async now => {
        const { value } = await this.reader.poll(queries.repository(repository.name), null);
        const info = /** @type {import("./github/queries.js").RepositoryInfo} */ (value);
        const { stars } = this.#state(repository.name);
        const today = local(now, this.config.timeZone);
        const countNow = repository.reports.stars && (!stars || (stars.day < today.day && today.minute >= this.config.starsAt));
        return {
          change: state => {
            state.info = info;
            if (countNow) state.stars = { day: today.day, count: info.stars };
            if (!repository.reports.stars) state.stars = null;
          },
          events: countNow && stars && stars.count !== info.stars ? [{ kind: "stars", at: now, stars: info.stars, before: stars.count }] : []
        };
      }
    };
  }

  /** @param {import("./config.js").Repository} repository */
  async #planSources(repository) {
    const { info, sources: known } = this.#state(repository.name);
    if (!info) return;
    const sources = sourcesOf(repository, info.defaultBranch, { anonymous: this.reader.github.anonymous });
    const wanted = new Set(sources.map(({ id }) => id));
    const stale = Object.keys(known).filter(id => !wanted.has(id));
    if (stale.length) await this.store.update(draft => { for (const id of stale) delete draft.repositories[repository.name].sources[id]; });
    const planned = this.#tasks.filter(task => task.repository === repository && task.id !== "info").map(({ id }) => id);
    if (planned.length === wanted.size && planned.every(id => wanted.has(id))) return;

    this.#tasks = this.#tasks.filter(task => task.repository !== repository || task.id === "info");
    for (const source of sources) {
      this.#tasks.push({
        id: source.id, repository, every: source.every, due: 0, failures: 0, known: "never",
        ask: async now => {
          const { next, events, waitMs, gap } = await source.poll({
            reader: this.reader, repo: repository.name, previous: this.#state(repository.name).sources[source.id], cutoff: this.cutoff, now
          });
          if (gap) this.log.warn(`${repository.name}: more has changed during a break (${source.id}) than GitHub lets one read; the oldest part is left out`);
          return { change: state => { state.sources[source.id] = next; }, events, waitMs };
        }
      });
    }
    this.#spread();
  }

  /** Makes every pause longer by the same measure when the usual pace would take more than the budget. */
  #spread() {
    const stretch = Math.max(1, this.hourly() / (this.reader.github.budget.forReports * plannedShare));
    if (stretch === this.#stretch) return;
    this.#stretch = stretch;
    if (stretch > 1) this.log.info(`The budget is ${this.config.requestsPerHour} requests an hour, so the pauses between them are ${stretch.toFixed(1)} times as long as usual`);
  }

  /** Requests an hour at the usual pace. */
  hourly() { return this.#tasks.reduce((sum, { every }) => sum + hour / every, 0); }

  /**
   * Asks the question that has waited longest.
   * @returns {Promise<number>} When to come back.
   */
  async step() {
    const now = this.now();
    if (this.#pausedUntil > now) return this.#pausedUntil;
    const task = this.#tasks.reduce((first, other) => (other.due < first.due ? other : first));
    if (task.due > now) return task.due;
    try {
      await this.#run(task, now);
    } catch (error) {
      await this.#failed(task, error);
    }
    await this.#announce(task.repository);
    return Math.max(this.#pausedUntil, Math.min(...this.#tasks.map(({ due }) => due)));
  }

  /** Whether every question was asked and answered, one way or the other. */
  get settled() { return this.#tasks.every(({ known }) => known !== "never"); }

  /** @param {Task} task @param {number} now */
  async #run(task, now) {
    const { name } = task.repository;
    const { change, events, waitMs = 0 } = await task.ask(now);
    const reports = events.flatMap(event => reportsOf(name, event));
    await this.store.update(draft => {
      change(draft.repositories[name]);
      draft.requests = { ...this.reader.github.budget.used };
      draft.told.tokenRefused = false;
      enqueue(draft, reports, { limit: this.config.queueLimit, now });
    });
    this.health.fine("token");
    if (task.known === "hidden") this.log.info(`${name}: can be seen again (${task.id})`);
    task.known = "fine";
    task.failures = 0;
    task.due = this.now() + Math.max(this.#pause(task), waitMs);
    if (reports.length) this.onReports();
    if (task.id === "info") await this.#planSources(task.repository);
  }

  /** @param {Task} task */
  #pause(task) {
    if (task.id === "info" && task.repository.reports.stars) return Math.min(infoEvery, this.#untilStars(task.repository.name));
    return task.every * this.#stretch;
  }

  /** @param {string} name */
  #untilStars(name) {
    const { day, minute: at } = local(this.now(), this.config.timeZone);
    const { starsAt } = this.config;
    const counted = this.#state(name).stars?.day === day;
    const minutes = at < starsAt ? starsAt - at : counted ? 24 * 60 - at + starsAt : 1;
    return minutes * minute;
  }

  /** @param {Task} task @param {unknown} error */
  async #failed(task, error) {
    const now = this.now();
    const what = `${task.repository.name} (${task.id})`;
    const trouble = error instanceof GitHubError ? error.trouble : null;
    if (trouble === "limited") {
      // The question keeps its place; nobody else may ask either.
      this.#pausedUntil = Math.max(/** @type {GitHubError} */ (error).until, now + second);
      return;
    }
    if (trouble === "token") {
      this.#pausedUntil = now + 15 * minute;
      const message = /** @type {GitHubError} */ (error).message;
      this.health.trouble("token", message);
      this.log.error(message);
      if (!this.store.state.told.tokenRefused) {
        await this.#tell("GitHub refuses my token: it has expired or was revoked. I see nothing new until it is replaced.",
          draft => { draft.told.tokenRefused = true; });
      }
      return;
    }
    if (trouble === "hidden") {
      if (task.known !== "hidden") this.log.warn(`${what}: cannot be seen, next attempt in an hour`, error);
      task.known = "hidden";
      task.failures = 0;
      task.due = now + hour;
      return;
    }
    // GitHub, the network or our own disk. The next try asks the same question, so nothing is lost.
    task.failures++;
    const wait = Math.min(minute * 2 ** Math.min(task.failures - 1, 10), 15 * minute) * (0.8 + Math.random() * 0.2);
    task.due = now + wait;
    this.log.warn(`${what}: failed, next attempt in ${Math.round(wait / second)} s`, error);
  }

  /**
   * News about the bot itself.
   * @param {string} text
   * @param {(draft: State) => void} change
   * @param {string | null} [repo]
   */
  async #tell(text, change, repo = null) {
    const now = this.now();
    await this.store.update(draft => {
      change(draft);
      enqueue(draft, [{ repo, at: now, text, link: null }], { limit: this.config.queueLimit, now });
    });
    this.onReports();
  }

  /** GitHub says with every answer when the token ends. @param {number} at */
  async tokenEnds(at) {
    if (at - this.now() > warnBeforeExpiry || this.store.state.told.tokenExpiry === at || this.#expiry === at) return;
    this.#expiry = at;
    await this.#tell(`My GitHub token expires on ${stamp(at, this.config.timeZone)}. Replace it before that, or I will see nothing new.`,
      draft => { draft.told.tokenExpiry = at; });
  }

  /** The first message about a repository, once everything about it was asked: how things stand, and none of the history. @param {import("./config.js").Repository} repository */
  async #announce(repository) {
    const { name, branches } = repository;
    const state = this.#state(name);
    const tasks = this.#tasks.filter(task => task.repository === repository);
    // A question that keeps failing does not hold the first message back for ever.
    if (state.announced === "watching" || tasks.some(({ known, failures }) => known === "never" && failures < 3)) return;
    if (!state.info) {
      if (state.announced === "hidden" || tasks[0].known !== "hidden") return;
      const why = this.reader.github.anonymous ? "it is private and I have no token" : "my token has no access to it";
      await this.#tell(`I cannot see this repository: it does not exist, or ${why}. I check once an hour.`,
        draft => { draft.repositories[name].announced = "hidden"; }, name);
      return;
    }

    const watched = [...new Set([state.info.defaultBranch, ...branches])];
    const sentences = [`Watching from now on. Branches: ${watched.map(branchName).join(", ")}.`];
    for (const branch of watched) {
      /** @type {import("./sources/ci.js").CiState | undefined} */
      const ci = state.sources[`ci:${branch}`];
      const failing = Object.values(ci?.workflows ?? {}).filter(workflow => workflow.failing);
      if (failing.length === 0) continue;
      const names = failing.slice(0, 5).map(({ name: workflow, failing: run }) => runName({ name: workflow, number: run?.number ?? 0 }));
      sentences.push(`CI on ${branchName(branch)} is failing now: ${names.join(", ")}${failing.length > 5 ? " and others" : ""}.`);
    }
    const counts = Object.entries(alertNames).filter(([about]) => state.sources[`alerts:${about}`]?.open > 0)
      .map(([about, title]) => `${title} ${openAlerts(state.sources[`alerts:${about}`].open)}`);
    if (counts.length) sentences.push(`Open alerts: ${counts.join(", ")}.`);
    const unseen = this.blindSpots(repository);
    if (unseen.length) sentences.push(`I cannot see: ${unseen.join(", ")}.`);
    await this.#tell(sentences.join(" "), draft => { draft.repositories[name].announced = "watching"; }, name);
  }

  /** What was asked for and cannot be seen, in words. @param {import("./config.js").Repository} repository */
  blindSpots(repository) {
    const hidden = this.#tasks.filter(task => task.repository === repository && task.known === "hidden").map(({ id }) => {
      const [kind, about] = [id.split(":")[0], id.slice(id.indexOf(":") + 1)];
      if (kind === "alerts") return `${alertNames[/** @type {keyof typeof alertNames} */ (about)]} alerts`;
      if (kind === "ci") return `CI on ${branchName(about)}`;
      if (kind === "push") return `the branch ${branchName(about)}`;
      return kind === "items" ? "PRs and issues" : kind;
    });
    if (repository.reports.security && this.reader.github.anonymous) hidden.push("security alerts (they need a GitHub token)");
    return hidden;
  }
}

/** One page is read, so a full one means "at least". @param {number} count */
export const openAlerts = count => (count >= 100 ? "over 99" : String(count));

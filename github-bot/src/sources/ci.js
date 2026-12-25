// Finished workflow runs of one branch.
import { GitHubError } from "../github/client.js";
import { pageSize, queries } from "../github/queries.js";
import { day, minute } from "../time.js";

/**
 * @typedef {import("../github/queries.js").Run} Run
 * @typedef {{ id: number, number: number, attempt: number }} Which
 *
 * @typedef {object} CiState
 * @property {string | null} etag
 * @property {number} newest When the newest run seen was created.
 * @property {number[]} listed Runs on the first page, which tells about them by itself.
 * @property {Record<string, number>} seen Recent runs that need no more attention, with the attempt that was read.
 * @property {Record<string, { attempt: number, createdAt: number, askedAt: number }>} waiting Runs that have not finished.
 * @property {Record<string, { name: string, good: Which | null, failing: (Which & { count: number, since: number, askedAt: number }) | null }>} workflows
 */

/** GitHub lists a run a moment after it is created, and not always in order. */
const slack = 10 * minute;
const mostPages = 10;
const rememberedRuns = 300;

const bad = new Set(["failure", "timed_out", "startup_failure"]);

/** @param {Which} a @param {Which} b */
const newer = (a, b) => a.number > b.number || (a.number === b.number && a.attempt > b.attempt);

/** @param {Run} run @returns {Which} */
const which = ({ id, number, attempt }) => ({ id, number, attempt });

/**
 * Takes one finished run into the state of its workflow and says what is worth telling about it.
 * @param {CiState["workflows"]} workflows
 * @param {Run} run
 * @param {string} branch
 * @returns {import("../reports.js").Event | null}
 */
function judge(workflows, run, branch) {
  // Cancelled, skipped and neutral runs say nothing about the branch.
  if (!(bad.has(run.conclusion ?? "") || run.conclusion === "success")) return null;
  const workflow = (workflows[run.workflow] ??= { name: run.name, good: null, failing: null });
  workflow.name = run.name;
  const { good, failing } = workflow;

  if (run.conclusion === "success") {
    if (!good || newer(run, good)) workflow.good = which(run);
    if (!failing || !newer(run, failing)) return null;
    workflow.failing = null;
    return { kind: "ci-fixed", at: run.at, branch, run, after: failing.count };
  }
  if (failing) {
    failing.count++;
    if (newer(run, failing)) Object.assign(failing, which(run));
    return null;
  }
  // A slow run of an older commit can fail after a newer one has passed. It is told, and the branch stays good.
  const overtaken = good !== null && newer(good, run);
  if (!overtaken) workflow.failing = { ...which(run), count: 1, since: run.at, askedAt: 0 };
  return { kind: "ci-failed", at: run.at, branch, run, overtaken };
}

/**
 * Runs that have slid off the first page and may still change: those that have not finished, and the failed one
 * a workflow is waiting to see repeated.
 * @param {CiState} state
 * @param {Set<number>} listed
 * @param {number} now
 */
function lookedUp(state, listed, now) {
  // GitHub ends a run after 35 days at the latest.
  for (const [id, run] of Object.entries(state.waiting)) if (now - run.createdAt > 36 * day) delete state.waiting[id];
  const wanted = [
    ...Object.entries(state.waiting).map(([id, run]) => ({ id: Number(id), entry: run })),
    ...Object.values(state.workflows).flatMap(({ failing }) =>
      (failing && now - failing.since < 3 * day ? [{ id: failing.id, entry: failing }] : []))
  ];
  return wanted.filter(({ id, entry }) => !listed.has(id) && now - entry.askedAt >= 10 * minute)
    .sort((a, b) => a.entry.askedAt - b.entry.askedAt).slice(0, 3);
}

/** @param {string} branch @returns {import("./index.js").Source<CiState>} */
export const ci = branch => ({
  id: `ci:${branch}`,
  every: minute,
  async poll({ reader, repo, previous, cutoff, now }) {
    const first = await reader.poll(queries.runs(repo, branch), previous?.etag);
    /** @type {CiState} */
    const next = previous ? structuredClone(previous) : { etag: null, newest: 0, listed: [], seen: {}, waiting: {}, workflows: {} };
    next.etag = first.etag;
    /** @type {Run[]} */
    const finished = [];
    const page = first.value ?? [];
    if (first.changed) next.listed = page.map(run => run.id);
    const listed = new Set(next.listed);

    /** @param {Run} run */
    const take = run => {
      const known = next.seen[run.id] ?? next.waiting[run.id]?.attempt;
      const news = known === undefined ? !previous || run.createdAt >= previous.newest - slack : run.attempt > known || run.id in next.waiting;
      if (!news) return;
      if (!run.ofBranch) {
        next.seen[run.id] = run.attempt;
        return;
      }
      if (!run.done) {
        next.waiting[run.id] = { attempt: run.attempt, createdAt: run.createdAt, askedAt: next.waiting[run.id]?.askedAt ?? 0 };
        delete next.seen[run.id];
        return;
      }
      delete next.waiting[run.id];
      next.seen[run.id] = run.attempt;
      finished.push(run);
    };

    let pages = 1;
    let gap = false;
    for (let runs = page; runs.length > 0;) {
      const allKnown = runs.every(run => run.id in next.seen || run.id in next.waiting);
      runs.forEach(take);
      next.newest = Math.max(next.newest, ...runs.map(run => run.createdAt));
      const oldest = Math.min(...runs.map(run => run.createdAt));
      if (!previous || allKnown || runs.length < pageSize.runs || oldest < previous.newest - slack) break;
      if (pages === mostPages) {
        gap = true;
        break;
      }
      runs = (await reader.poll(queries.runs(repo, branch, ++pages), null)).value ?? [];
    }

    for (const { id, entry } of lookedUp(next, listed, now)) {
      entry.askedAt = now;
      try {
        const { value: run } = await reader.poll(queries.run(repo, id), null);
        if (!run || !run.done) continue;
        if (id in next.waiting) {
          delete next.waiting[id];
          finished.push(run);
        } else if (run.attempt > /** @type {any} */ (entry).attempt) finished.push(run);
      } catch (error) {
        if (!(error instanceof GitHubError && error.trouble === "hidden")) throw error;
        delete next.waiting[id]; // deleted on GitHub
      }
    }

    const remembered = Object.keys(next.seen).map(Number).sort((a, b) => b - a);
    for (const id of remembered.slice(rememberedRuns)) if (!listed.has(id)) delete next.seen[id];

    finished.sort((a, b) => a.id - b.id || a.attempt - b.attempt);
    const events = [];
    for (const run of finished) {
      const event = judge(next.workflows, run, branch);
      if (event && (previous || run.at >= cutoff)) events.push(event);
    }
    return { next, events, gap, waitMs: first.waitMs };
  }
});

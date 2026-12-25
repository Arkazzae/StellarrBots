// Pull requests and issues: GitHub lists both in one answer, so watching them costs one request.
import { pageSize, queries } from "../github/queries.js";
import { minute } from "../time.js";

/**
 * @typedef {import("../github/queries.js").Item} Item
 * @typedef {{ etag: string | null, newest: number, known: Record<string, "open" | "closed" | "merged"> }} ItemsState
 */

const slack = 2 * minute;
const mostPages = 20;
const remembered = 500;

/**
 * @param {Item} item
 * @param {ItemsState["known"]} known
 * @param {number} since Nothing before it is news.
 * @returns {import("../reports.js").Event | null}
 */
function change(item, known, since) {
  const before = known[item.number];
  if (before === item.state) return null;
  const opened = before === undefined && item.createdAt >= since;
  if (item.state === "open") {
    if (opened) return { kind: "opened", at: item.createdAt, item };
    return before === undefined ? null : { kind: "reopened", at: item.updatedAt, item };
  }
  // Closed for longer than we have been looking: somebody wrote a comment on it.
  if (item.closedAt < since) return null;
  return { kind: "closed", at: item.closedAt, item, opened };
}

/** @param {{ pulls: boolean, issues: boolean }} reports @returns {import("./index.js").Source<ItemsState>} */
export const items = reports => ({
  id: "items",
  every: 2 * minute,
  async poll({ reader, repo, previous, cutoff }) {
    const first = await reader.poll(queries.items(repo), previous?.etag);
    if (previous && !first.changed) return { next: { ...previous, etag: first.etag }, events: [], waitMs: first.waitMs };

    const since = previous ? previous.newest - slack : cutoff;
    let page = first.value ?? [];
    const found = [...page];
    const more = () => page.length === pageSize.items && page[page.length - 1].updatedAt >= since;
    for (let pages = 1; more() && pages < mostPages;) {
      page = (await reader.poll(queries.items(repo, ++pages), null)).value ?? [];
      found.push(...page);
    }

    const known = { ...previous?.known };
    const events = [];
    // Oldest change first. An item that moved between two pages is there twice; the second look finds nothing new.
    for (const item of found.toReversed()) {
      if (item.updatedAt < since && previous) continue;
      const event = change(item, known, since);
      known[item.number] = item.state;
      if (event && (item.pull ? reports.pulls : reports.issues)) events.push(event);
    }
    const numbers = Object.keys(known).map(Number).sort((a, b) => b - a);
    const recent = new Set(found.map(item => item.number));
    for (const number of numbers.slice(remembered)) if (!recent.has(number)) delete known[number];
    const newest = Math.max(previous?.newest ?? 0, found[0]?.updatedAt ?? first.serverTime);
    return { next: { etag: first.etag, newest, known }, events: events.sort((a, b) => a.at - b.at), gap: more(), waitMs: first.waitMs };
  }
});

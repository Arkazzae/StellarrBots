// The words of every report. One event is one line: what happened, then a link that is written out in full.
import { escapeText } from "@stellarr/sdk/bots";
import { links } from "./github/queries.js";
import { counted, foreign, quoted } from "./text.js";

/**
 * @typedef {import("./github/queries.js").Run} Run
 * @typedef {import("./github/queries.js").Item} Item
 *
 * @typedef {{ at: number } & (
 *   { kind: "ci-failed", branch: string, run: Run, overtaken: boolean } |
 *   { kind: "ci-fixed", branch: string, run: Run, after: number } |
 *   { kind: "opened", item: Item } | { kind: "reopened", item: Item } | { kind: "closed", item: Item, opened: boolean } |
 *   { kind: "released", release: import("./github/queries.js").Release } |
 *   { kind: "pushed", branch: string, from: string, to: string, commits: number, rewritten: boolean, title: string, author: string } |
 *   { kind: "alerts", about: import("./github/queries.js").AlertKind, alerts: import("./github/queries.js").Alert[] } |
 *   { kind: "stars", stars: number, before: number }
 * )} Event
 *
 * A line of a message. `repo` is null for news about the bot itself.
 * @typedef {{ repo: string | null, at: number, text: string, link: string | null }} Report
 */

/** @param {string} branch */
export const branchName = branch => foreign(branch, 60);

/** @param {string} repo */
export const repositoryName = repo => escapeText(repo);

/** @param {Pick<Run, "name" | "number">} run */
export const runName = run => `${quoted(run.name, 50)} #${run.number}`;

export const alertNames = { code: "code scanning", dependabot: "Dependabot", secrets: "secret scanning" };

const severities = new Set(["critical", "high", "medium", "low", "error", "warning", "note"]);

const outcomes = /** @type {Record<string, string>} */ ({ timed_out: "timed out", startup_failure: "did not start" });

/** @param {{ author: string }} from */
const by = ({ author }) => (author ? ` by ${foreign(author, 40)}` : "");

/** @param {Item} item */
const itemName = ({ pull, number }) => `${pull ? "PR" : "issue"} #${number}`;

/** @param {string} repo @param {Item} item */
const itemLink = (repo, { pull, number }) => (pull ? links.pull(repo, number) : links.issue(repo, number));

/** @param {Item} item */
function itemEnd({ pull, state, reason }) {
  if (state === "merged") return "merged";
  if (pull) return "closed without merging";
  return { not_planned: "closed as not planned", duplicate: "closed as a duplicate" }[reason ?? ""] ?? "closed";
}

/** @param {string} text */
const capital = text => text[0].toUpperCase() + text.slice(1);

/** Above this many alerts at once a list helps nobody: the message gives the number and the page with all of them. */
const listedAlerts = 3;

/** @param {string} repo @param {Extract<Event, { kind: "alerts" }>} event @returns {Omit<Report, "repo" | "at">[]} */
function alertLines(repo, { about, alerts }) {
  if (alerts.length <= listedAlerts) {
    return alerts.map(({ number, title, severity }) => ({
      text: `New ${alertNames[about]} alert #${number}${severities.has(severity ?? "") ? ` (${severity})` : ""}: ${quoted(title)}`,
      link: links.alerts(repo, about, number)
    }));
  }
  const urgent = alerts.filter(({ severity }) => severity === "critical" || severity === "high").length;
  return [{
    text: `${alerts.length} new ${alertNames[about]} alerts${urgent ? `, ${urgent} of them high or critical` : ""}`,
    link: links.alerts(repo, about)
  }];
}

/** @param {string} repo @param {Event} event @returns {Omit<Report, "repo" | "at">[]} */
function lines(repo, event) {
  switch (event.kind) {
    case "ci-failed": {
      const { run, branch, overtaken } = event;
      return [{
        text: `**CI ${outcomes[run.conclusion ?? ""] ?? "failed"}** on ${branchName(branch)}: ${runName(run)}, ${quoted(run.title, 70)}${overtaken ? " (a newer run has already passed)" : ""}`,
        link: links.run(repo, run.id)
      }];
    }
    case "ci-fixed": {
      const after = event.after > 1 ? ` after ${event.after} failed runs` : "";
      return [{ text: `CI on ${branchName(event.branch)} passes again${after}: ${runName(event.run)}`, link: links.run(repo, event.run.id) }];
    }
    case "opened": {
      const { item } = event;
      return [{ text: `New ${itemName(item)}${item.draft ? " (draft)" : ""}${by(item)}: ${quoted(item.title)}`, link: itemLink(repo, item) }];
    }
    case "reopened": {
      const { item } = event;
      return [{ text: `${capital(itemName(item))} reopened: ${quoted(item.title)}`, link: itemLink(repo, item) }];
    }
    case "closed": {
      const { item, opened } = event;
      const start = opened ? `New ${itemName(item)}${by(item)}, already` : capital(itemName(item));
      return [{ text: `${start} ${itemEnd(item)}: ${quoted(item.title)}`, link: itemLink(repo, item) }];
    }
    case "released": {
      const { tag, name, prerelease } = event.release;
      const title = name && name !== tag ? `: ${quoted(name)}` : "";
      return [{ text: `**New ${prerelease ? "pre-release" : "release"} ${foreign(tag, 60)}**${title}`, link: links.release(repo, tag) }];
    }
    case "pushed": {
      const { branch, commits, rewritten, title, author, from, to } = event;
      const last = `${quoted(title, 70)}${author ? ` (${foreign(author, 40)})` : ""}`;
      if (rewritten) return [{ text: `${branchName(branch)}: history rewritten (force push), now at ${last}`, link: links.commit(repo, to) }];
      return [{
        text: `${branchName(branch)}: ${counted(commits, "new commit", "new commits")}, ${commits === 1 ? "" : "the latest "}${last}`,
        link: commits === 1 ? links.commit(repo, to) : links.between(repo, from, to)
      }];
    }
    case "alerts": return alertLines(repo, event);
    case "stars": {
      const change = event.stars - event.before;
      return [{ text: `Stars: ${event.stars} (${change > 0 ? "+" : "−"}${Math.abs(change)})`, link: null }];
    }
  }
}

/** @param {string} repo @param {Event} event @returns {Report[]} */
export const reportsOf = (repo, event) => lines(repo, event).map(line => ({ repo, at: event.at, ...line }));

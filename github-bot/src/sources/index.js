// What is watched in a repository. A source asks GitHub once in a while, compares the answer with what it knew
// and returns the new knowledge together with the events, so that both are stored in one step.
import { alerts } from "./alerts.js";
import { ci } from "./ci.js";
import { items } from "./items.js";
import { push } from "./push.js";
import { releases } from "./releases.js";

/**
 * @typedef {object} Question
 * @property {import("../github/client.js").Reader} reader
 * @property {string} repo
 * @property {number} cutoff On the first look, nothing older is news. Infinity: nothing at all.
 * @property {number} now
 */

/**
 * @template S
 * @typedef {object} Source
 * @property {string} id
 * @property {number} every How often to ask, when the budget allows it.
 * @property {(question: Question & { previous: S | undefined }) => Promise<{ next: S, events: import("../reports.js").Event[], waitMs: number, gap?: boolean }>} poll
 * `waitMs`: how long GitHub wants to be left alone about this.
 * `gap`: so much happened that the oldest part of it could not be read.
 */

/**
 * @param {import("../config.js").Repository} repository
 * @param {string} defaultBranch
 * @param {{ anonymous: boolean }} access
 * @returns {Source<any>[]}
 */
export function sourcesOf({ branches, reports }, defaultBranch, { anonymous }) {
  const watched = [...new Set([defaultBranch, ...branches])];
  return [
    ...(reports.ci ? watched.map(ci) : []),
    ...(reports.pulls || reports.issues ? [items(reports)] : []),
    ...(reports.push ? [push(defaultBranch)] : []),
    ...(reports.releases ? [releases()] : []),
    // GitHub shows alerts to nobody without a token.
    ...(reports.security && !anonymous ? [alerts("code"), alerts("dependabot"), alerts("secrets")] : [])
  ];
}

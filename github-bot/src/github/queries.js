// What the bot asks GitHub, and the few fields it keeps of each answer. Everything here only reads.

/** @template T @typedef {import("./client.js").Query<T>} Query */

/**
 * @typedef {{ defaultBranch: string, stars: number, private: boolean }} RepositoryInfo
 * @typedef {{ id: number, workflow: number, name: string, number: number, attempt: number, done: boolean,
 *   conclusion: string | null, title: string, at: number, createdAt: number, ofBranch: boolean }} Run
 * @typedef {{ number: number, pull: boolean, title: string, author: string, state: "open" | "closed" | "merged",
 *   reason: string | null, draft: boolean, createdAt: number, updatedAt: number, closedAt: number }} Item
 * @typedef {{ id: number, tag: string, name: string, draft: boolean, prerelease: boolean, publishedAt: number }} Release
 * @typedef {{ number: number, title: string, severity: string | null, createdAt: number }} Alert
 * @typedef {"code" | "dependabot" | "secrets"} AlertKind
 */

/** @param {unknown} value */
const time = value => (typeof value === "string" ? Date.parse(value) || 0 : 0);

/** @param {unknown} value @returns {any[]} */
function list(value) {
  if (!Array.isArray(value)) throw new TypeError("expected a list");
  return value;
}

/** @param {unknown} value */
function whole(value) {
  if (!Number.isSafeInteger(value)) throw new TypeError("expected a whole number");
  return /** @type {number} */ (value);
}

/** @param {unknown} value */
function commitId(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{40,64}$/.test(value)) throw new TypeError("expected a commit id");
  return value;
}

/** Runs of a pull request, or of a fork's branch with the same name, say nothing about the branch. */
const foreignEvents = ["pull_request", "pull_request_target", "pull_request_review", "pull_request_review_comment"];

/** @param {any} run @returns {Run} */
const readRun = run => ({
  id: whole(run.id),
  workflow: whole(run.workflow_id),
  name: String(run.name ?? run.path ?? "workflow"),
  number: whole(run.run_number),
  attempt: run.run_attempt ?? 1,
  done: run.status === "completed",
  conclusion: run.conclusion ?? null,
  title: String(run.display_title ?? ""),
  at: time(run.updated_at),
  createdAt: time(run.created_at),
  ofBranch: !foreignEvents.includes(run.event) && (!run.head_repository || !run.repository || run.head_repository.id === run.repository.id)
});

export const pageSize = { runs: 50, items: 30, alerts: 100, pulls: 100 };

const alertQueries = {
  code: { path: "code-scanning/alerts?", read: (/** @type {any} */ alert) => ({
    title: alert.rule?.description ?? alert.rule?.name ?? "", severity: alert.rule?.security_severity_level ?? alert.rule?.severity ?? null }) },
  dependabot: { path: "dependabot/alerts?", read: (/** @type {any} */ alert) => ({
    title: [alert.dependency?.package?.name, alert.security_advisory?.summary].filter(Boolean).join(": "),
    severity: alert.security_vulnerability?.severity ?? alert.security_advisory?.severity ?? null }) },
  // `hide_secret` keeps the secret itself out of the answer, so the bot never holds it.
  secrets: { path: "secret-scanning/alerts?hide_secret=true&", read: (/** @type {any} */ alert) => ({
    title: alert.secret_type_display_name ?? alert.secret_type ?? "", severity: null }) }
};

/** @param {string} branch */
const inPath = branch => branch.split("/").map(encodeURIComponent).join("/");

export const queries = {
  /** @param {string} repo @returns {Query<RepositoryInfo>} */
  repository: repo => ({
    path: `/repos/${repo}`,
    read: body => {
      if (typeof body.default_branch !== "string") throw new TypeError("expected a default branch");
      return { defaultBranch: body.default_branch, stars: whole(body.stargazers_count), private: body.private === true };
    }
  }),

  /** @param {string} repo @param {string} branch @param {number} [page] @returns {Query<Run[]>} */
  runs: (repo, branch, page = 1) => ({
    path: `/repos/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&exclude_pull_requests=true&per_page=${pageSize.runs}&page=${page}`,
    read: body => list(body.workflow_runs).map(readRun)
  }),

  /** @param {string} repo @param {number} id @returns {Query<Run>} */
  run: (repo, id) => ({ path: `/repos/${repo}/actions/runs/${id}?exclude_pull_requests=true`, read: readRun }),

  /** Issues and pull requests in one list. @param {string} repo @param {number} [page] @returns {Query<Item[]>} */
  items: (repo, page = 1) => ({
    path: `/repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=${pageSize.items}&page=${page}`,
    read: body => list(body).map(item => ({
      number: whole(item.number),
      pull: Boolean(item.pull_request),
      title: String(item.title ?? ""),
      author: String(item.user?.login ?? ""),
      state: item.state === "open" ? "open" : item.pull_request?.merged_at ? "merged" : "closed",
      reason: item.state_reason ?? null,
      draft: item.draft === true,
      createdAt: time(item.created_at),
      updatedAt: time(item.updated_at),
      closedAt: time(item.closed_at)
    }))
  }),

  /** @param {string} repo @returns {Query<{ number: number, title: string, author: string, draft: boolean, createdAt: number }[]>} */
  openPulls: repo => ({
    path: `/repos/${repo}/pulls?state=open&sort=created&direction=desc&per_page=${pageSize.pulls}`,
    read: body => list(body).map(pull => ({
      number: whole(pull.number), title: String(pull.title ?? ""), author: String(pull.user?.login ?? ""),
      draft: pull.draft === true, createdAt: time(pull.created_at)
    }))
  }),

  /** @param {string} repo @returns {Query<Release[]>} */
  releases: repo => ({
    path: `/repos/${repo}/releases?per_page=30`,
    read: body => list(body).map(release => ({
      id: whole(release.id), tag: String(release.tag_name ?? ""), name: String(release.name ?? ""),
      draft: release.draft === true, prerelease: release.prerelease === true, publishedAt: time(release.published_at)
    }))
  }),

  /** The commit a branch is at. @param {string} repo @param {string} branch @returns {Query<string>} */
  head: (repo, branch) => ({ path: `/repos/${repo}/git/ref/heads/${inPath(branch)}`, read: body => commitId(body.object?.sha) }),

  /**
   * How two commits relate. The second page, since only the first one carries the changed files and their patches.
   * @param {string} repo @param {string} from @param {string} to
   * @returns {Query<{ commits: number, rewritten: boolean }>}
   */
  between: (repo, from, to) => ({
    path: `/repos/${repo}/compare/${from}...${to}?per_page=1&page=2`,
    read: body => ({ commits: whole(body.total_commits), rewritten: body.status !== "ahead" })
  }),

  /** @param {string} repo @param {string} id @returns {Query<{ title: string, author: string }>} */
  commit: (repo, id) => ({
    path: `/repos/${repo}/git/commits/${id}`,
    read: body => ({ title: String(body.message ?? "").trim().split(/\r?\n/)[0], author: String(body.author?.name ?? "") })
  }),

  /** The commit a branch was at, roughly, at a time. @param {string} repo @param {string} branch @param {number} at @returns {Query<string | null>} */
  headBefore: (repo, branch, at) => ({
    path: `/repos/${repo}/commits?sha=${encodeURIComponent(branch)}&until=${new Date(at).toISOString()}&per_page=1`,
    read: body => (list(body).length ? commitId(body[0].sha) : null)
  }),

  /** Open alerts, newest first. @param {string} repo @param {AlertKind} kind @returns {Query<Alert[]>} */
  alerts: (repo, kind) => ({
    path: `/repos/${repo}/${alertQueries[kind].path}state=open&sort=created&direction=desc&per_page=${pageSize.alerts}`,
    read: body => list(body).map(alert => {
      const { title, severity } = alertQueries[kind].read(alert);
      return { number: whole(alert.number), title: String(title), severity, createdAt: time(alert.created_at) };
    })
  })
};

const site = "https://github.com";

/** Links are made here from numbers and names, never copied from an answer. */
export const links = {
  /** @param {string} repo */
  repository: repo => `${site}/${repo}`,
  /** @param {string} repo @param {number} id */
  run: (repo, id) => `${site}/${repo}/actions/runs/${id}`,
  /** @param {string} repo @param {number} number */
  pull: (repo, number) => `${site}/${repo}/pull/${number}`,
  /** @param {string} repo @param {number} number */
  issue: (repo, number) => `${site}/${repo}/issues/${number}`,
  /** @param {string} repo @param {string} tag */
  release: (repo, tag) => {
    // The last full stop too: a reader of the message takes it for the end of a sentence.
    const name = encodeURIComponent(tag).replace(/\.$/, "%2E").replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    return tag !== "" && name.length <= 200 ? `${site}/${repo}/releases/tag/${name}` : `${site}/${repo}/releases`;
  },
  /** @param {string} repo @param {string} id */
  commit: (repo, id) => `${site}/${repo}/commit/${id.slice(0, 12)}`,
  /** @param {string} repo @param {string} from @param {string} to */
  between: (repo, from, to) => `${site}/${repo}/compare/${from.slice(0, 12)}...${to.slice(0, 12)}`,
  /** @param {string} repo @param {AlertKind} kind @param {number} [number] */
  alerts: (repo, kind, number) => {
    const section = { code: "code-scanning", dependabot: "dependabot", secrets: "secret-scanning" }[kind];
    return `${site}/${repo}/security/${section}${number === undefined ? "" : `/${number}`}`;
  }
};

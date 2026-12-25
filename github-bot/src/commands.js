// The answers to /github. Each is read from GitHub when it is asked for, unless the reports have just read the same.
import { decline } from "@stellarr/sdk/bots";
import { GitHubError } from "./github/client.js";
import { links, pageSize, queries } from "./github/queries.js";
import { openAlerts } from "./poller.js";
import { alertNames, branchName, repositoryName, runName } from "./reports.js";
import { clean, foreign, messageLimit, quoted, shorten } from "./text.js";
import { ago, hour, minute, second, stamp } from "./time.js";

/**
 * @typedef {import("./github/queries.js").Run} Run
 * @typedef {import("./config.js").Repository} Repository
 * @typedef {<T>(query: import("./github/client.js").Query<T>, maxAge?: number) => Promise<T>} Ask
 */

/** Stellarr waits 15 seconds for an answer. */
const patience = 10 * second;
const atOnce = 4;
const listedPulls = 10;

/** @type {Record<string, "status" | "prs" | "ci">} */
const topics = { status: "status", prs: "prs", pr: "prs", ci: "ci" };

/** Shown to the member alone, as plain text of at most 200 characters. @param {string} reason */
const refuse = reason => decline(shorten(clean(reason), 200));

const notHere = "I do not answer in this channel.";

/**
 * The last word of every workflow on a branch, and the run that is on its way.
 * @param {Run[]} runs Newest first.
 */
function latest(runs) {
  /** @type {Map<number, { last: Run | null, running: Run | null }>} */
  const workflows = new Map();
  for (const run of runs) {
    if (!run.ofBranch) continue;
    const found = workflows.get(run.workflow) ?? { last: null, running: null };
    workflows.set(run.workflow, found);
    if (!run.done) found.running ??= found.last ? null : run;
    else if (["success", "failure", "timed_out", "startup_failure"].includes(run.conclusion ?? "")) found.last ??= run;
  }
  const all = [...workflows.values()];
  const last = all.flatMap(({ last }) => (last ? [last] : []));
  return {
    good: last.filter(run => run.conclusion === "success"),
    bad: last.filter(run => run.conclusion !== "success"),
    running: all.flatMap(({ running }) => (running ? [running] : []))
  };
}

/**
 * Lines up to the limit of a message, and a word about the rest.
 * @param {string[]} lines
 */
function fit(lines) {
  const more = "… there is more; name a repository to see the rest.";
  let text = "";
  for (const line of lines) {
    const longer = text === "" ? line : `${text}\n${line}`;
    if (longer.length > messageLimit - more.length - 1) return `${text}\n${more}`;
    text = longer;
  }
  return text;
}

/**
 * @template T, R
 * @param {T[]} items
 * @param {(item: T) => Promise<R>} work
 * @returns {Promise<R[]>}
 */
async function inTurns(items, work) {
  /** @type {R[]} */
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

/**
 * The owner of any server on the instance can install the bot, so where a command comes from decides what it is told.
 * With `commandChannels` it is answered there and nowhere else. Without, `botChannel` is told everything, and any other
 * channel only what anyone can see on GitHub: nothing about private repositories, not even their names, and no alerts.
 * @param {object} options
 * @param {import("./github/client.js").Reader} options.reader
 * @param {import("./config.js").Config} options.config
 * @param {import("./log.js").Log} options.log
 * @param {() => number} [options.now]
 * @returns {Record<string, import("@stellarr/sdk/bots").CommandHandler>}
 */
export function createCommands({ reader, config, log, now = Date.now }) {
  const { anonymous } = reader.github;
  const usualAge = anonymous ? 3 * minute : minute;

  /** @param {Repository} repository @param {Ask} ask */
  const watched = async ({ name, branches }, ask) => {
    const { defaultBranch } = await ask(queries.repository(name), 6 * hour);
    return [...new Set([defaultBranch, ...branches])];
  };

  /** @param {Repository} repository @param {Ask} ask @param {boolean} trusted */
  async function status(repository, ask, trusted) {
    const { name } = repository;
    const branches = await watched(repository, ask);
    const lines = await Promise.all(branches.map(async branch => {
      const { good, bad, running } = latest(await ask(queries.runs(name, branch)));
      const underway = running.length ? `, ${running.length} running` : "";
      if (bad.length > 0) {
        const others = bad.length > 1 ? ` and ${bad.length - 1} more` : "";
        return `${branchName(branch)}: **CI is failing**, ${runName(bad[0])}${others}, ${ago(bad[0].at, now())}${underway} ${links.run(name, bad[0].id)}`;
      }
      if (good.length === 0) return `${branchName(branch)}: no CI runs${underway}`;
      return `${branchName(branch)}: CI passes, the last run ${ago(Math.max(...good.map(run => run.at)), now())}${underway}`;
    }));
    const pulls = await ask(queries.openPulls(name));
    lines.push(`Open PRs: ${pulls.length === pageSize.pulls ? "over 99" : pulls.length}`);
    if (!trusted) return lines;
    if (anonymous) return [...lines, "Alerts: I cannot see them without a GitHub token"];
    const alerts = await Promise.all(/** @type {(keyof typeof alertNames)[]} */ (Object.keys(alertNames))
      .map(async kind => {
        try { return `${alertNames[kind]} ${openAlerts((await ask(queries.alerts(name, kind), 5 * minute)).length)}`; }
        catch (error) {
          if (error instanceof GitHubError && error.trouble === "hidden") return `${alertNames[kind]}: no access`;
          throw error;
        }
      }));
    return [...lines, `Open alerts: ${alerts.join(", ")}`];
  }

  /** @param {Repository} repository @param {Ask} ask */
  async function prs({ name }, ask) {
    const pulls = await ask(queries.openPulls(name));
    if (pulls.length === 0) return ["No open PRs"];
    const lines = pulls.slice(0, listedPulls).map(({ number, title, author, draft, createdAt }) =>
      `#${number} ${quoted(title, 80)} (${[foreign(author, 40), draft ? "draft" : "", ago(createdAt, now())].filter(Boolean).join(", ")}) ${links.pull(name, number)}`);
    if (pulls.length > listedPulls) lines.push(`And ${pulls.length === pageSize.pulls ? "over 89" : pulls.length - listedPulls} more: ${links.repository(name)}/pulls`);
    return lines;
  }

  /** @param {Repository} repository @param {Ask} ask */
  async function ci(repository, ask) {
    const { name } = repository;
    const branches = await watched(repository, ask);
    return (await Promise.all(branches.map(async branch => {
      const { good, bad, running } = latest(await ask(queries.runs(name, branch)));
      const at = branchName(branch);
      const lines = bad.slice(0, 8).map(run => `${at}: **failed** ${runName(run)}, ${ago(run.at, now())} ${links.run(name, run.id)}`);
      if (running.length) lines.push(`${at}: running ${running.slice(0, 8).map(runName).join(", ")}`);
      if (good.length) lines.push(`${at}: passed ${good.slice(0, 8).map(runName).join(", ")}${good.length > 8 ? ` and ${good.length - 8} more` : ""}`);
      return lines.length ? lines : [`${at}: no CI runs`];
    }))).flat();
  }

  const answers = { status, prs, ci };

  /** @param {Repository[]} known @param {string} wanted */
  const matching = (known, wanted) => known.filter(({ name }) =>
    [name, name.slice(name.indexOf("/") + 1)].some(form => form.toLowerCase() === wanted.toLowerCase()));

  /** @param {unknown} error */
  const trouble = error => {
    if (!(error instanceof GitHubError)) return "something went wrong, and the bot's log has the details";
    if (error.trouble === "limited") return `the limit of requests to GitHub is used up until ${stamp(error.until, config.timeZone)}`;
    if (error.trouble === "token") return "GitHub refuses the token the bot uses";
    if (error.trouble === "hidden") return "the bot cannot see this repository or a part of it";
    return "GitHub does not answer right now";
  };

  /**
   * The repositories anyone can see on GitHub. One that GitHub does not show, or tells nothing new about, is left out
   * like a private one; `failure` is the last reason other than "not shown".
   * @param {AbortSignal} signal
   */
  async function openToAll(signal) {
    // Without a token the bot sees public ones only.
    const maxAge = anonymous ? 6 * hour : minute;
    /** @type {unknown} */
    let failure = null;
    const open = await inTurns(config.repositories, async ({ name }) => {
      try {
        const { value, at } = await reader.recent(queries.repository(name), maxAge, signal);
        if (now() - at >= maxAge) throw new GitHubError("unavailable", "only an old answer, and it may have been made private since");
        return !value.private;
      } catch (error) {
        if (error instanceof GitHubError && error.trouble === "hidden") return false;
        failure = error;
        log.warn(`/github, ${name}`, error);
        return false;
      }
    });
    return { known: config.repositories.filter((_, index) => open[index]), failure };
  }

  return {
    async github({ args, channelId }) {
      if (config.commandChannels && !config.commandChannels.includes(channelId)) return refuse(notHere);
      const trusted = config.commandChannels !== null || channelId === config.botChannel;
      const words = clean([args.what, args.repo].filter(Boolean).join(" ")).split(" ").filter(Boolean);
      const topic = topics[words[0]?.toLowerCase() ?? "status"];
      const wanted = topic && words.length > 0 ? words[1] : words[0];

      const giveUp = AbortSignal.timeout(patience);
      const { known, failure: unsure } = trusted ? { known: config.repositories, failure: null } : await openToAll(giveUp);
      if (known.length === 0) return refuse(unsure ? `I cannot tell: ${trouble(unsure)}.` : notHere);
      const chosen = wanted === undefined ? known : matching(known, wanted);
      if (chosen.length === 0) {
        if (!topic && words.length === 1 && !words[0].includes("/")) return refuse(`I do not know “${shorten(words[0], 40)}”. Try status, prs or ci.`);
        const named = `“${shorten(wanted ?? "", 60)}”`;
        const names = known.map(({ name }) => name).join(", ");
        // Elsewhere the words are the same for a private repository as for one that is not watched.
        return refuse(trusted ? `I do not watch ${named}. I know: ${names}` : `I cannot tell about ${named} in this channel, only about: ${names}`);
      }

      let oldest = Infinity;
      /** @type {unknown} */
      let failure = null;
      /** @type {Ask} */
      const ask = async (query, maxAge = usualAge) => {
        const { value, at } = await reader.recent(query, maxAge, giveUp);
        if (at < now() - maxAge) oldest = Math.min(oldest, at);
        return value;
      };
      const parts = await inTurns(chosen, async repository => {
        const title = `**${repositoryName(repository.name)}**`;
        try { return [title, ...await answers[topic ?? "status"](repository, ask, trusted)]; }
        catch (error) {
          failure = error;
          log.warn(`/github, ${repository.name}`, error);
          return [title, `I cannot tell: ${trouble(error)}`];
        }
      });
      if (failure && chosen.length === 1) return refuse(`I cannot tell: ${trouble(failure)}.`);
      const note = oldest < Infinity ? [`As of ${stamp(oldest, config.timeZone)}, since GitHub gave nothing newer.`] : [];
      return fit([...note, ...parts.flat()]);
    }
  };
}

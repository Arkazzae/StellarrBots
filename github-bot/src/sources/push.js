// What was pushed to the default branch, as one line however many commits it is.
import { GitHubError } from "../github/client.js";
import { queries } from "../github/queries.js";
import { minute } from "../time.js";

/** @typedef {{ etag: string | null, commit: string }} PushState */

/** @param {string} branch @returns {import("./index.js").Source<PushState>} */
export const push = branch => ({
  id: `push:${branch}`,
  every: 2 * minute,
  async poll({ reader, repo, previous, cutoff }) {
    const { value: commit, etag, serverTime, waitMs } = await reader.poll(queries.head(repo, branch), previous?.etag);
    let from = previous?.commit;
    // Only a trial run looks back before its own start.
    if (!previous && commit && Number.isFinite(cutoff)) from = (await reader.poll(queries.headBefore(repo, branch, cutoff), null)).value ?? undefined;
    if (!commit || commit === from || !from) return { next: { etag, commit: commit ?? from ?? "" }, events: [], waitMs };

    let commits = 0;
    let rewritten = true;
    try {
      const { value } = await reader.poll(queries.between(repo, from, commit), null);
      if (value) ({ commits, rewritten } = value);
    } catch (error) {
      // After a forced push GitHub may no longer have the old commit.
      if (!(error instanceof GitHubError && error.trouble === "hidden")) throw error;
    }
    const { value: last } = await reader.poll(queries.commit(repo, commit), null);
    return {
      next: { etag, commit },
      events: [{ kind: "pushed", at: serverTime, branch, from, to: commit, commits, rewritten, title: last?.title ?? "", author: last?.author ?? "" }],
      waitMs
    };
  }
});

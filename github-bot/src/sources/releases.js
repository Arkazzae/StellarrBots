import { queries } from "../github/queries.js";
import { minute } from "../time.js";

/** @typedef {{ etag: string | null, newest: number, known: number[] }} ReleasesState */

const slack = 10 * minute;

/** @returns {import("./index.js").Source<ReleasesState>} */
export const releases = () => ({
  id: "releases",
  every: 10 * minute,
  async poll({ reader, repo, previous, cutoff }) {
    const { value, etag, serverTime, waitMs } = await reader.poll(queries.releases(repo), previous?.etag);
    if (!value) return { next: { ...(previous ?? { newest: serverTime, known: [] }), etag }, events: [], waitMs };
    const since = previous ? previous.newest - slack : cutoff;
    // A draft gets its time when it is published, which may be long after it was made.
    const published = value.filter(release => !release.draft);
    const news = published.filter(release => !previous?.known.includes(release.id) && release.publishedAt >= since);
    return {
      next: {
        etag,
        newest: Math.max(previous?.newest ?? (published.length ? 0 : serverTime), ...published.map(release => release.publishedAt)),
        known: [...new Set([...published.map(release => release.id), ...(previous?.known ?? [])])].slice(0, 100)
      },
      events: news.sort((a, b) => a.publishedAt - b.publishedAt).map(release => ({ kind: "released", at: release.publishedAt, release })),
      waitMs
    };
  }
});

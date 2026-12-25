// New security alerts of one kind. GitHub numbers them, so a higher number is a new alert.
import { queries } from "../github/queries.js";
import { minute } from "../time.js";

/** @typedef {{ etag: string | null, highest: number, open: number }} AlertsState */

/** @param {import("../github/queries.js").AlertKind} about @returns {import("./index.js").Source<AlertsState>} */
export const alerts = about => ({
  id: `alerts:${about}`,
  every: 15 * minute,
  async poll({ reader, repo, previous, cutoff }) {
    const { value, etag, serverTime, waitMs } = await reader.poll(queries.alerts(repo, about), previous?.etag);
    if (!value) return { next: { ...(previous ?? { highest: 0, open: 0 }), etag }, events: [], waitMs };
    const fresh = value.filter(alert => (previous ? alert.number > previous.highest : alert.createdAt >= cutoff)).sort((a, b) => a.number - b.number);
    return {
      next: { etag, highest: Math.max(previous?.highest ?? 0, ...value.map(alert => alert.number)), open: value.length },
      events: fresh.length ? [{ kind: "alerts", at: serverTime, about, alerts: fresh }] : [],
      waitMs
    };
  }
});

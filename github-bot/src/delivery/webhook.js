// Delivery through an incoming webhook: the other way, for a bot without the permission `messages.send` and for
// instances older than 0.8.0. Switched on with "delivery": "webhook" in the configuration.
import { webhookAddress } from "../addresses.js";
import { clean } from "../text.js";
import { second } from "../time.js";

/** @param {Response} response */
async function problem(response) {
  try {
    const body = /** @type {any} */ (await response.json());
    return clean(body?.detail ?? body?.title ?? "").slice(0, 200);
  } catch { return ""; }
}

/** @param {string | null} header */
function retryAfter(header) {
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 3600) * second : undefined;
}

/**
 * @param {{ url: import("../secret.js").Secret, allowPlaintext?: boolean, timeoutMs?: number }} options
 * @returns {import("../outbox.js").Delivery}
 */
export function webhookDelivery({ url, allowPlaintext = false, timeoutMs = 15 * second }) {
  const address = webhookAddress(url.reveal(), { allowPlaintext });
  if ("fault" in address) throw new Error(address.fault);
  return {
    async post({ text, key }) {
      let response;
      try {
        response = await fetch(address.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${address.secret}`, "Idempotency-Key": key },
          body: JSON.stringify({ content: text }),
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (error) {
        const cause = error instanceof Error && error.cause instanceof Error ? /** @type {NodeJS.ErrnoException} */ (error.cause).code : null;
        return { result: "retry", why: `Stellarr does not answer${cause ? ` (${cause})` : ""}` };
      }
      const { status } = response;
      if (status === 400 || status === 409 || status === 413 || status === 415)
        return { result: "refused", why: `Stellarr refused the text (HTTP ${status}) ${await problem(response)}`.trim() };
      await response.body?.cancel().catch(() => {});
      if (status === 200 || status === 204) return { result: "delivered" };
      if (status === 429) return { result: "retry", why: "the webhook has posted as much as it may for now", afterMs: retryAfter(response.headers.get("retry-after")) };
      if (status === 404)
        return { result: "blocked", why: "the webhook does not exist (404): it was deleted or its secret rotated, its channel is gone, or webhooks are off in Cockpit" };
      if (status >= 500 || status === 408) return { result: "retry", why: `Stellarr is in trouble (HTTP ${status})` };
      return { result: "blocked", why: `unexpected answer from Stellarr (HTTP ${status}); check the webhook's address and the proxy` };
    }
  };
}

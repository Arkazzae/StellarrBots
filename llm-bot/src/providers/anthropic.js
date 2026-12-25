// Anthropic Claude, through the Messages API: https://platform.claude.com/docs/en/api/messages/create
import { base64, count, kindOf, megabyte, saysTooLong } from "./provider.js";

/** The types of https://platform.claude.com/docs/en/api/errors */
const kinds = /** @type {Record<string, import("./provider.js").FaultKind>} */ ({
  authentication_error: "key", permission_error: "key", billing_error: "paid", not_found_error: "model", request_too_large: "long",
  rate_limit_error: "busy", api_error: "busy", timeout_error: "busy", overloaded_error: "busy"
});

/** @param {import("./provider.js").Part} part */
const content = part => (part.kind === "text"
  ? { type: "text", text: part.text }
  : { type: part.kind === "pdf" ? "document" : "image", source: { type: "base64", media_type: part.type, data: base64(part) } });

/** @type {import("./provider.js").Provider} */
export const anthropic = {
  baseUrl: "https://api.anthropic.com",
  keyVariable: "ANTHROPIC_API_KEY",
  accepts: {
    // 10 MB each, counted after base64 has made it a third larger.
    picture: { types: ["image/jpeg", "image/png", "image/gif", "image/webp"], largest: 7 * megabyte },
    pdf: { types: ["application/pdf"], largest: 12 * megabyte }
  },
  usual: ["picture", "pdf"],

  request({ model, key, thinking, maxOutputTokens }, { system, turns }) {
    return {
      path: "/v1/messages",
      headers: { "x-api-key": key?.reveal() ?? "", "anthropic-version": "2026-10-21" },
      body: {
        model, max_tokens: maxOutputTokens, system,
        messages: turns.map(({ role, parts }) => ({ role, content: parts.map(content) })),
        // The current models decide by themselves how much to think, and this says how hard they try.
        ...(thinking === null ? {} : { output_config: { effort: thinking } })
      }
    };
  },

  answer(body) {
    const usage = body?.usage;
    const stop = body?.stop_reason;
    return {
      text: (body?.content ?? []).map((/** @type {any} */ block) => (block?.type === "text" ? block.text : "")).join(""),
      inputTokens: count(usage?.input_tokens) + count(usage?.cache_creation_input_tokens) + count(usage?.cache_read_input_tokens),
      outputTokens: count(usage?.output_tokens),
      stop: stop === "refusal" ? "refused" : stop === "max_tokens" || stop === "model_context_window_exceeded" ? "length" : "end"
    };
  },

  fault(status, body) {
    const message = String(body?.error?.message ?? "");
    const code = String(body?.error?.details?.error_code ?? body?.error?.type ?? "");
    // A limit of the account comes as 429 with this code, a limit somebody set there comes as 400 and only says so.
    if (code === "enforced_spend_limit_reached" || (status === 400 && /usage limits|credit balance/i.test(message))) return { kind: "paid", code, message };
    return { kind: kinds[code] ?? (status === 400 && saysTooLong(message) ? "long" : kindOf(status)), code, message };
  }
};

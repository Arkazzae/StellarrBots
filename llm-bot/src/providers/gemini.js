// Google Gemini, through its Interactions API: https://ai.google.dev/gemini-api/docs/interactions-overview
import { base64, count, kindOf, megabyte, saysTooLong } from "./provider.js";

/** The codes of https://ai.google.dev/gemini-api/docs/api-errors#generation-blocked-codes */
const blocked = ["safety", "recitation", "language", "prohibited_content", "spii", "blocklist", "content_blocked"];

/** @type {Record<string, import("./provider.js").FaultKind>} */
const kinds = {
  quota_exceeded: "quota", payment_required: "paid", authentication: "key", permission_denied: "key", model_not_found: "model", api_key_invalid: "key"
};

const fileType = { picture: "image", pdf: "document", audio: "audio" };

/** @param {import("./provider.js").Part} part */
const content = part => (part.kind === "text"
  ? { type: "text", text: part.text }
  : { type: fileType[part.kind], data: base64(part), mime_type: part.type });

/** @type {import("./provider.js").Provider} */
export const gemini = {
  baseUrl: "https://generativelanguage.googleapis.com",
  keyVariable: "GEMINI_API_KEY",
  // A request with files inside may have 20 MB in all, and base64 makes a file a third larger.
  accepts: {
    picture: { types: ["image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"], largest: 10 * megabyte },
    pdf: { types: ["application/pdf"], largest: 12 * megabyte },
    audio: { types: ["audio/wav", "audio/mpeg", "audio/ogg", "audio/flac", "audio/aac", "audio/m4a", "audio/webm", "audio/aiff"], largest: 12 * megabyte }
  },
  usual: ["picture", "pdf", "audio"],

  request({ model, key, thinking, maxOutputTokens }, { system, turns }) {
    return {
      path: "/v1beta/interactions",
      headers: { "x-goog-api-key": key?.reveal() ?? "", "Api-Revision": "2026-05-20" },
      body: {
        model,
        // Otherwise Google keeps the conversation, for up to 55 days.
        store: false,
        system_instruction: system,
        input: turns.map(({ role, parts }) => ({ type: role === "user" ? "user_input" : "model_output", content: parts.map(content) })),
        generation_config: { max_output_tokens: maxOutputTokens, ...(thinking === null ? {} : { thinking_level: thinking }) }
      }
    };
  },

  answer(body) {
    const text = (body?.steps ?? [])
      .filter((/** @type {any} */ step) => step?.type === "model_output")
      .flatMap((/** @type {any} */ step) => step.content ?? [])
      .map((/** @type {any} */ part) => (part?.type === "text" ? part.text : ""))
      .join("");
    const refused = text === "" && (body?.errors ?? []).some((/** @type {any} */ error) => blocked.includes(error?.code));
    return {
      text,
      inputTokens: count(body?.usage?.total_input_tokens),
      outputTokens: count(body?.usage?.total_output_tokens) + count(body?.usage?.total_thought_tokens),
      stop: refused ? "refused" : body?.status === "incomplete" ? "length" : "end"
    };
  },

  fault(status, body) {
    // The documented shape is { error: { code: "authentication", message } }. A key that does not exist is refused by a
    // part of Google in front of the API, with [{ error: { code: 400, message, status, details: [{ reason }] } }].
    const error = (Array.isArray(body) ? body[0] : body)?.error;
    const detail = Array.isArray(error?.details) ? error.details.find((/** @type {any} */ item) => typeof item?.reason === "string") : null;
    const code = String(typeof error?.code === "string" ? error.code : detail?.reason ?? error?.status ?? "").toLowerCase();
    const message = String(error?.message ?? "");
    const kind = blocked.includes(code) ? "refused" : kinds[code] ?? (status === 400 && saysTooLong(message) ? "long" : kindOf(status));
    return { kind, code, message };
  }
};

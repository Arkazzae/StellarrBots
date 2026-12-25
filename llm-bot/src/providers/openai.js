// OpenAI, through the Responses API: https://developers.openai.com/api/reference/resources/responses/methods/create
import { bearer, count, dataUrl, kindOf, megabyte, saysTooLong } from "./provider.js";

/** The codes of https://developers.openai.com/api/docs/guides/error-codes, and in the last line those of OpenRouter. */
const kinds = /** @type {Record<string, import("./provider.js").FaultKind>} */ ({
  invalid_api_key: "key", model_not_found: "model", context_length_exceeded: "long", content_filter: "refused", content_policy_violation: "refused",
  insufficient_quota: "paid", credit_balance_exhausted: "paid", organization_spend_limit_exceeded: "paid", project_spend_limit_exceeded: "paid",
  api_key_spend_limit_exceeded: "paid", organization_usage_limit_exceeded: "paid",
  rate_limit_exceeded: "busy", slow_down: "busy", server_error: "busy", server_is_overloaded: "busy",
  refusal: "refused", string_too_long: "long", payment_required: "paid", token_limit_exceeded: "paid"
});

/**
 * What an error of OpenAI means, by its code. The servers that imitate its API use the same shape.
 * @param {number} status
 * @param {any} error
 * @returns {import("./provider.js").Fault}
 */
export function openaiFault(status, error) {
  const message = String((typeof error === "string" ? error : error?.message) ?? "");
  const code = String(error?.code ?? error?.type ?? "");
  // `invalid_prompt` is a refusal or a mistake in the request; only the message tells which.
  const refused = code === "invalid_prompt" && /policy|flagged|safety/i.test(message);
  const known = kinds[code] ?? kinds[String(error?.type ?? "")];
  return { kind: refused ? "refused" : known ?? (status === 400 && saysTooLong(message) ? "long" : kindOf(status)), code, message };
}

/** @param {import("./provider.js").Part} part */
const content = part => {
  switch (part.kind) {
    case "text": return { type: "input_text", text: part.text };
    case "picture": return { type: "input_image", image_url: dataUrl(part), detail: "auto" };
    case "pdf": return { type: "input_file", filename: part.name, file_data: dataUrl(part) };
    case "audio": return { type: "input_audio", audio_url: dataUrl(part) };
  }
};

/** @type {import("./provider.js").Provider} */
export const openai = {
  baseUrl: "https://api.openai.com/v1",
  keyVariable: "OPENAI_API_KEY",
  accepts: {
    // GIF is missing because an animated one would end the whole request with an error. Stellarr's preview stands in.
    picture: { types: ["image/png", "image/jpeg", "image/webp"], largest: 12 * megabyte },
    pdf: { types: ["application/pdf"], largest: 12 * megabyte },
    audio: { types: ["audio/wav", "audio/mpeg"], largest: 12 * megabyte }
  },
  // Few of its models listen. For one that does, "accepts" in the configuration can add audio.
  usual: ["picture", "pdf"],

  request({ model, key, thinking, maxOutputTokens }, { system, turns }) {
    return {
      path: "/responses",
      headers: bearer(key),
      body: {
        model,
        // Otherwise OpenAI keeps the answer for 30 days or more.
        store: false,
        instructions: system,
        input: turns.map(({ role, parts }) => ({
          role, content: role === "assistant" ? parts.map(part => (part.kind === "text" ? part.text : "")).join("") : parts.map(content)
        })),
        max_output_tokens: maxOutputTokens,
        ...(thinking === null ? {} : { reasoning: { effort: thinking } })
      }
    };
  },

  answer(body) {
    if (body?.status === "failed") return openaiFault(200, body.error);
    const blocks = (body?.output ?? []).filter((/** @type {any} */ item) => item?.type === "message").flatMap((/** @type {any} */ item) => item.content ?? []);
    const text = blocks.map((/** @type {any} */ block) => (block?.type === "output_text" ? block.text : "")).join("");
    const cut = body?.status === "incomplete";
    const refused = blocks.some((/** @type {any} */ block) => block?.type === "refusal") || (cut && body.incomplete_details?.reason === "content_filter");
    return {
      text, inputTokens: count(body?.usage?.input_tokens), outputTokens: count(body?.usage?.output_tokens),
      stop: refused ? "refused" : cut ? "length" : "end"
    };
  },

  fault: (status, body) => openaiFault(status, body?.error)
};

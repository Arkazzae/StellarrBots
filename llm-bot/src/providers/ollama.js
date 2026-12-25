// Ollama, through its own API: https://docs.ollama.com/api/chat. Unlike the compatible one, it lets the context be set.
import { base64, bearer, count, kindOf, megabyte, post, saysTooLong } from "./provider.js";

/** Pictures travel beside the text, so the text says where each one belongs. @param {import("./provider.js").Turn} turn */
function message({ role, parts }) {
  /** @type {string[]} */
  const images = [];
  const content = parts.map(part => (part.kind === "text" ? part.text : `    [picture ${images.push(base64(part))}]`)).join("\n");
  return { role, content, ...(images.length ? { images } : {}) };
}

/** @type {import("./provider.js").Provider} */
export const ollama = {
  baseUrl: "http://localhost:11434",
  keyVariable: null,
  accepts: { picture: { types: ["image/png", "image/jpeg", "image/webp"], largest: 12 * megabyte } },
  usual: [],

  /** Only some models see, and Ollama knows which. */
  async ask(target, signal) {
    const { status, body } = await post(`${target.baseUrl}/api/show`, { headers: bearer(target.key), body: { model: target.model }, signal });
    return status === 200 && body?.capabilities?.includes("vision") ? ["picture"] : [];
  },

  request({ model, key, thinking, maxOutputTokens, contextTokens }, { system, turns }) {
    return {
      path: "/api/chat",
      headers: bearer(key),
      body: {
        model, stream: false,
        messages: [{ role: "system", content: system }, ...turns.map(message)],
        ...(thinking === null ? {} : { think: thinking }),
        // Always the same number, because Ollama loads the model again when it changes. Without it Ollama may take only
        // 4,096 and drop the beginning of the conversation without a word.
        options: { num_ctx: contextTokens, num_predict: maxOutputTokens }
      }
    };
  },

  answer(body) {
    if (typeof body?.error === "string") return ollama.fault(200, body);
    return {
      text: String(body?.message?.content ?? ""),
      inputTokens: count(body?.prompt_eval_count), outputTokens: count(body?.eval_count), stop: body?.done_reason === "length" ? "length" : "end"
    };
  },

  fault(status, body) {
    const message = String(body?.error?.message ?? body?.error ?? "");
    return { kind: status === 400 && saysTooLong(message) ? "long" : status === 200 ? "busy" : kindOf(status), code: "", message };
  }
};

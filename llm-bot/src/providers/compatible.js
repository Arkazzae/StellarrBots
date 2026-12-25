// Everything that imitates OpenAI's Chat Completions, https://developers.openai.com/api/reference/resources/chat:
// LM Studio, vLLM, OpenRouter, llama.cpp and many more. They agree on this much, so nothing else is sent.
import { base64, bearer, count, dataUrl, megabyte } from "./provider.js";
import { openaiFault } from "./openai.js";

/** @param {import("./provider.js").Part} part */
const content = part => {
  switch (part.kind) {
    case "text": return { type: "text", text: part.text };
    case "picture": return { type: "image_url", image_url: { url: dataUrl(part) } };
    case "pdf": return { type: "file", file: { filename: part.name, file_data: dataUrl(part) } };
    case "audio": return { type: "input_audio", input_audio: { data: base64(part), format: part.type === "audio/wav" ? "wav" : "mp3" } };
  }
};

/** Some servers know only text and expect it as a plain string. @param {import("./provider.js").Turn} turn */
const message = ({ role, parts }) => ({
  role, content: parts.every(part => part.kind === "text") ? parts.map(part => ("text" in part ? part.text : "")).join("\n") : parts.map(content)
});

/**
 * What went wrong, also when it is only said inside an answer. OpenRouter repeats the HTTP status as the code and puts
 * the reason beside it.
 * @param {any} body
 */
function errorOf(body) {
  const error = body?.error ?? body?.choices?.[0]?.error ?? null;
  return typeof error?.code === "number" ? { ...error, status: error.code, code: error.metadata?.error_type } : error;
}

/** @type {import("./provider.js").Provider} */
export const compatible = {
  baseUrl: null,
  keyVariable: null,
  accepts: {
    picture: { types: ["image/png", "image/jpeg", "image/webp"], largest: 12 * megabyte },
    pdf: { types: ["application/pdf"], largest: 12 * megabyte },
    audio: { types: ["audio/wav", "audio/mpeg"], largest: 12 * megabyte }
  },
  // Nobody says what the model behind the address takes, so the configuration has to.
  usual: [],

  request({ model, key, thinking, maxOutputTokens }, { system, turns }) {
    return {
      path: "/chat/completions",
      headers: bearer(key),
      body: {
        model, max_tokens: maxOutputTokens, messages: [{ role: "system", content: system }, ...turns.map(message)],
        ...(thinking === null ? {} : { reasoning_effort: thinking })
      }
    };
  },

  answer(body) {
    const error = errorOf(body);
    // OpenRouter answers with HTTP 200 when the provider behind it fails halfway.
    if (error) return openaiFault(error.status ?? 500, error);
    const choice = body?.choices?.[0];
    // A server that does not take the thoughts out leaves them in front of the answer.
    const text = String(choice?.message?.content ?? "").replace(/^\s*<think>[^]*?<\/think>\s*/, "");
    const reason = choice?.finish_reason;
    return {
      text, inputTokens: count(body?.usage?.prompt_tokens), outputTokens: count(body?.usage?.completion_tokens),
      stop: (reason === "content_filter" || choice?.message?.refusal) && text === "" ? "refused" : reason === "length" ? "length" : "end"
    };
  },

  // Some servers put the message right into the body.
  fault: (status, body) => openaiFault(status, errorOf(body) ?? body)
};

// What every provider has in common: the words of the interface, the request itself and the faults it can end with.

/**
 * @typedef {"picture" | "pdf" | "audio"} FileKind
 *
 * @typedef {{ kind: "text", text: string }} TextPart
 * @typedef {{ kind: FileKind, type: string, name: string, bytes: Uint8Array }} FilePart
 * @typedef {TextPart | FilePart} Part
 * @typedef {{ role: "user" | "assistant", parts: Part[] }} Turn The first turn is always a user's, and the roles alternate.
 *
 * @typedef {object} Question
 * @property {string} system
 * @property {Turn[]} turns
 *
 * @typedef {object} Answer
 * @property {string} text May be empty.
 * @property {number} inputTokens
 * @property {number} outputTokens What the model thought counts too, because it is paid for.
 * @property {"end" | "length" | "refused"} stop
 *
 * @typedef {{ types: readonly string[], largest: number }} Takes `largest` is in bytes, before the file is encoded.
 * @typedef {Partial<Record<FileKind, Takes>>} Accepts
 *
 * @typedef {object} Provider One module for each, with nothing but the shapes of its requests and answers.
 * @property {string | null} baseUrl Null when the operator has to name it.
 * @property {string | null} keyVariable The environment variable with the key. Null when none is needed.
 * @property {Accepts} accepts What it takes, if the model does.
 * @property {readonly FileKind[]} usual What its models take when the configuration does not say.
 * @property {(target: Target, question: Question) => { path: string, headers: Record<string, string>, body: object }} request
 * @property {(body: any) => Answer | Fault} answer A fault too, because some come with HTTP 200.
 * @property {(status: number, body: any) => Fault} fault
 * @property {(target: Target, signal: AbortSignal) => Promise<readonly FileKind[] | null>} [ask] Asks the provider what a model takes.
 *
 * @typedef {object} Target A model of the configuration, with the key it needs.
 * @property {string} model
 * @property {string} baseUrl
 * @property {import("../secret.js").Secret | null} key
 * @property {string | boolean | null} thinking
 * @property {number} maxOutputTokens
 * @property {number} contextTokens
 *
 * @typedef {"key" | "model" | "paid" | "quota" | "busy" | "long" | "refused" | "request" | "network" | "empty"} FaultKind
 *   key: refused. model: unknown. paid: no money or a limit of the account. quota: used up for today. busy: another
 *   attempt may work. long: more than the model reads. refused: by the provider's safety rules. request: anything else
 *   that is wrong with the request. network: no answer. empty: an answer without a text.
 * @typedef {{ kind: FaultKind, code: string, message: string }} Fault
 */

export const megabyte = 1024 * 1024;

export class ProviderError extends Error {
  /**
   * @param {Fault} fault
   * @param {{ status?: number, retry?: boolean, afterMs?: number | null, spent?: number, cause?: unknown }} [details]
   *   `retry`: whether the same request may work a moment later. `afterMs`: the pause the provider asked for.
   *   `spent`: the tokens it cost all the same.
   */
  constructor({ kind, code, message }, { status, retry = false, afterMs = null, spent = 0, cause } = {}) {
    // The log gets this. A provider may quote what it was sent, so nothing long in quotation marks is kept.
    const said = message.replace(/(["'`])(?:(?!\1)[^]){60,}?\1/g, "$1…$1").slice(0, 300);
    super([status && `HTTP ${status}`, code, said].filter(Boolean).join(", "), { cause });
    this.name = "ProviderError";
    this.kind = kind;
    this.retry = retry;
    this.afterMs = afterMs;
    this.spent = spent;
  }
}

/** Far more than an answer in JSON can be. */
const largestAnswer = 16 * megabyte;

/** `Retry-After` in milliseconds, given as seconds or as a date. @param {Headers} headers */
function pause(headers) {
  const text = headers.get("retry-after");
  if (!text) return null;
  const ms = /^\d+(\.\d+)?$/.test(text) ? Number(text) * 1000 : Date.parse(text) - Date.now();
  return Number.isFinite(ms) ? Math.max(ms, 0) : null;
}

/** @param {Response} response */
async function readBody(response) {
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body ?? []) {
    length += chunk.length;
    if (length > largestAnswer) throw new Error("the answer is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * One request in JSON, one answer in JSON. The key goes to `url` and nowhere else, so a redirect is an error.
 * @param {string} url
 * @param {{ headers: Record<string, string>, body: object, signal: AbortSignal }} options
 * @returns {Promise<{ status: number, headers: Headers, body: any }>}
 */
export async function post(url, { headers, body, signal }) {
  let status = 0;
  try {
    const response = await fetch(url, {
      method: "POST", redirect: "manual", signal,
      headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
      body: JSON.stringify(body)
    });
    status = response.status;
    if (status >= 300 && status < 400) throw new Error("the address leads to another one; put that one into baseUrl");
    const text = await readBody(response);
    let parsed = null;
    try { parsed = JSON.parse(text); }
    catch { if (response.ok) throw new Error("the answer is not JSON; is this the address of the API?"); }
    return { status, headers: response.headers, body: parsed };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    const code = /** @type {NodeJS.ErrnoException} */ (cause)?.code ?? "";
    throw new ProviderError({ kind: "network", code, message: cause instanceof Error ? cause.message : "no answer" },
      { status: status || undefined, retry: status === 0, cause: error });
  }
}

/** The kind of a fault by its status alone, for whatever a provider does not say more about. @param {number} status @returns {FaultKind} */
export function kindOf(status) {
  if (status === 401 || status === 403) return "key";
  if (status === 402) return "paid";
  if (status === 404) return "model";
  if (status === 413) return "long";
  if (status === 408 || status === 409 || status === 429 || status >= 500) return "busy";
  return "request";
}

/** Whether a message says that the conversation is longer than the model reads. @param {string} message */
export const saysTooLong = message =>
  /context (?:length|window|size)|too (?:long|large)|(?:exceed|more than|maximum|limit)[^.]{0,60}\btokens?\b|\btokens?\b[^.]{0,60}(?:exceed|maximum|limit)/i.test(message);

/**
 * One question to a model. Repeating it is up to the caller.
 * @param {Provider} provider
 * @param {Target} target
 * @param {Question} question
 * @param {AbortSignal} signal
 * @returns {Promise<Answer>}
 */
export async function ask(provider, target, question, signal) {
  const { path, headers, body } = provider.request(target, question);
  const reply = await post(target.baseUrl + path, { headers, body, signal });
  if (reply.status < 200 || reply.status > 299) {
    const fault = provider.fault(reply.status, reply.body);
    const advice = reply.headers.get("x-should-retry");
    throw new ProviderError(fault, {
      status: reply.status, afterMs: pause(reply.headers),
      retry: advice === null ? fault.kind === "busy" : advice === "true"
    });
  }
  const answer = provider.answer(reply.body);
  if ("kind" in answer) throw new ProviderError(answer, { status: reply.status, retry: answer.kind === "busy" });
  const spent = answer.inputTokens + answer.outputTokens;
  if (answer.stop === "refused") throw new ProviderError({ kind: "refused", code: "", message: "the model or its safety rules refused" }, { spent });
  if (answer.text.trim() === "") {
    const message = answer.stop === "length" ? "maxOutputTokens was used up before the answer began; raise it or lower thinking" : "the answer has no text";
    throw new ProviderError({ kind: "empty", code: "", message }, { spent });
  }
  return answer;
}

/** A file as the APIs take it. @param {FilePart} part */
export const base64 = part => Buffer.from(part.bytes.buffer, part.bytes.byteOffset, part.bytes.byteLength).toString("base64");

/** @param {FilePart} part */
export const dataUrl = part => `data:${part.type};base64,${base64(part)}`;

/** The header for a key that may be missing. @param {import("../secret.js").Secret | null} key @returns {Record<string, string>} */
export const bearer = key => (key ? { Authorization: `Bearer ${key.reveal()}` } : {});

/** @param {unknown} value */
export const count = value => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);

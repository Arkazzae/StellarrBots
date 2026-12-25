// The requests to Gemini against the shapes of its reference, https://ai.google.dev/api/interactions-api, and what its
// answers and faults become.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gemini } from "../src/providers/gemini.js";
import { Model } from "../src/providers/index.js";
import { Secret } from "../src/secret.js";
import { FakeProvider, geminiAnswer } from "./helpers/fake-provider.js";

const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const question = {
  system: "Be brief.",
  turns: [
    { role: "user", parts: [{ kind: "text", text: "Hello" }] },
    { role: "assistant", parts: [{ kind: "text", text: "Hi" }] },
    { role: "user", parts: [
      { kind: "text", text: "Look" },
      { kind: "picture", type: "image/png", name: "a.png", bytes: Buffer.from("png") },
      { kind: "pdf", type: "application/pdf", name: "b.pdf", bytes: Buffer.from("pdf") },
      { kind: "audio", type: "audio/mpeg", name: "c.mp3", bytes: Buffer.from("mp3") }
    ] }
  ]
};

/** A model of the fake provider, asked once. */
async function ask(t, { config = {}, next = [], until = Date.now() + 60_000 } = {}) {
  const provider = await FakeProvider.start(t, () => geminiAnswer("Fine."));
  provider.next.push(...next);
  const model = new Model({ name: "gemini", provider: "gemini", model: "gemini-helium", baseUrl: provider.url, thinking: "low", maxOutputTokens: 1000, contextTokens: 9999, accepts: null, ...config },
    { key: new Secret("k-1"), log: quiet });
  const answer = await model.ask(question, { signal: AbortSignal.timeout(20_000), until }).catch(error => error);
  return { provider, model, answer };
}

test("the request has the documented shape", async t => {
  const { provider, answer } = await ask(t);
  const [request] = provider.requests;
  assert.equal(`${request.method} ${request.path}`, "POST /v1beta/interactions");
  assert.equal(request.headers["x-goog-api-key"], "k-1");
  assert.equal(request.headers["content-type"], "application/json");
  assert.deepEqual(request.body, {
    model: "gemini-helium", store: false, system_instruction: "Be brief.",
    input: [
      { type: "user_input", content: [{ type: "text", text: "Hello" }] },
      { type: "model_output", content: [{ type: "text", text: "Hi" }] },
      { type: "user_input", content: [
        { type: "text", text: "Look" }, { type: "image", data: "cG5n", mime_type: "image/png" },
        { type: "document", data: "cGRm", mime_type: "application/pdf" }, { type: "audio", data: "bXAz", mime_type: "audio/mpeg" }
      ] }
    ],
    generation_config: { max_output_tokens: 1000, thinking_level: "low" }
  });
  // The thoughts are paid for, so they count.
  assert.deepEqual(answer, { text: "Fine.", inputTokens: 7, outputTokens: 42, stop: "end" });
});

test("without a level of thinking the choice is the provider's", async t => {
  const { provider } = await ask(t, { config: { thinking: null } });
  assert.deepEqual(provider.requests[0].body.generation_config, { max_output_tokens: 1000 });
});

test("an answer that was cut, and one that never began", async t => {
  assert.equal((await ask(t, { next: [{ body: geminiAnswer("Half of", { status: "incomplete" }) }] })).answer.stop, "length");
  const { answer } = await ask(t, { next: [{ body: geminiAnswer("", { status: "incomplete" }) }] });
  assert.deepEqual([answer.kind, answer.spent], ["empty", 49]);
  assert.match(answer.message, /maxOutputTokens/);
});

test("each fault gets its kind", () => {
  const error = (code, message = "") => ({ error: { code, message } });
  for (const [status, body, kind] of [
    // What Google really answers to a key that does not exist, tried on 25 December 2026.
    [400, [{ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }], "key"],
    [401, error("authentication"), "key"], [403, error("permission_denied"), "key"], [402, error("payment_required"), "paid"],
    [404, error("model_not_found"), "model"], [429, error("rate_limit_exceeded"), "busy"], [429, error("quota_exceeded"), "quota"],
    [400, error("safety"), "refused"], [400, error("prohibited_content"), "refused"], [400, error("parameter_unknown", "Unknown parameter 'x'."), "request"],
    [400, error("invalid_request", "The input token count exceeds the maximum number of tokens allowed (1048576)."), "long"],
    [500, error("api_error"), "busy"], [503, null, "busy"], [504, "<html>", "busy"]
  ]) assert.equal(gemini.fault(status, body).kind, kind, `${status} ${JSON.stringify(body)}`);
});

test("only what may work a moment later is tried again, and only while there is time", async t => {
  const busy = { status: 429, headers: { "Retry-After": "0" }, body: { error: { code: "rate_limit_exceeded", message: "slow down" } } };
  const twice = await ask(t, { next: [busy, busy] });
  assert.equal(twice.answer.text, "Fine.");
  assert.equal(twice.provider.requests.length, 3);
  const thrice = await ask(t, { next: [busy, busy, busy] });
  assert.equal(thrice.answer.kind, "busy");
  const daily = await ask(t, { next: [{ status: 429, body: { error: { code: "quota_exceeded", message: "" } } }] });
  assert.deepEqual([daily.answer.kind, daily.provider.requests.length], ["quota", 1]);
  const late = await ask(t, { next: [{ ...busy, headers: { "Retry-After": "30" } }], until: Date.now() + 20_000 });
  assert.deepEqual([late.answer.kind, late.provider.requests.length], ["busy", 1]);
});

test("the key goes to one address only, and a page that is not the API is named", async t => {
  const other = await FakeProvider.start(t);
  const moved = await ask(t, { next: [{ status: 307, headers: { Location: other.url } }] });
  assert.equal(moved.answer.kind, "network");
  assert.match(moved.answer.message, /leads to another one/);
  assert.equal(other.requests.length, 0);
  const page = await ask(t, { next: [{ body: "<html>Welcome</html>" }] });
  assert.match(page.answer.message, /not JSON; is this the address of the API/);
});

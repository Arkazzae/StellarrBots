// The requests against the shapes in each provider's reference, and what the answers and the faults become. The
// addresses of the references are at the top of the files in src/providers/.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Model, providers } from "../src/providers/index.js";
import { ProviderError } from "../src/providers/provider.js";
import { Secret } from "../src/secret.js";
import { FakeProvider, geminiAnswer } from "./helpers/fake-provider.js";

const quiet = { info: () => {}, warn: () => {}, error: () => {} };
const text = words => ({ kind: "text", text: words });
const picture = { kind: "picture", type: "image/png", name: "a.png", bytes: Buffer.from("png") };
const pdf = { kind: "pdf", type: "application/pdf", name: "b.pdf", bytes: Buffer.from("pdf") };
const audio = { kind: "audio", type: "audio/mpeg", name: "c.mp3", bytes: Buffer.from("mp3") };
const question = (...files) => ({
  system: "Be brief.",
  turns: [{ role: "user", parts: [text("Hello")] }, { role: "assistant", parts: [text("Hi")] }, { role: "user", parts: [text("Look"), ...files, text("Well?")] }]
});

/** Each provider: the files it is shown, the request it must get, the answer it gives, and what that becomes. */
const cases = {
  gemini: {
    files: [picture, pdf, audio],
    path: "/v1beta/interactions", header: ["x-goog-api-key", "k-1"],
    body: {
      model: "a-model", store: false, system_instruction: "Be brief.",
      input: [
        { type: "user_input", content: [{ type: "text", text: "Hello" }] },
        { type: "model_output", content: [{ type: "text", text: "Hi" }] },
        { type: "user_input", content: [
          { type: "text", text: "Look" }, { type: "image", data: "cG5n", mime_type: "image/png" }, { type: "document", data: "cGRm", mime_type: "application/pdf" },
          { type: "audio", data: "bXAz", mime_type: "audio/mpeg" }, { type: "text", text: "Well?" }
        ] }
      ],
      generation_config: { max_output_tokens: 1000, thinking_level: "low" }
    },
    withoutThinking: body => delete body.generation_config.thinking_level,
    // The thoughts are paid for, so they count.
    answer: geminiAnswer("Fine."), tokens: [7, 42],
    cut: geminiAnswer("Half", { status: "incomplete" }), empty: geminiAnswer("", { status: "incomplete" }),
    refused: geminiAnswer("", { status: "failed", errors: [{ code: "safety", message: "" }] })
  },
  anthropic: {
    files: [picture, pdf],
    path: "/v1/messages", header: ["x-api-key", "k-1"], more: ["anthropic-version", "2026-10-21"],
    body: {
      model: "a-model", max_tokens: 1000, system: "Be brief.",
      messages: [
        { role: "user", content: [{ type: "text", text: "Hello" }] }, { role: "assistant", content: [{ type: "text", text: "Hi" }] },
        { role: "user", content: [
          { type: "text", text: "Look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "cG5n" } },
          { type: "document", source: { type: "base64", media_type: "application/pdf", data: "cGRm" } }, { type: "text", text: "Well?" }
        ] }
      ],
      output_config: { effort: "low" }
    },
    withoutThinking: body => delete body.output_config,
    answer: { type: "message", role: "assistant", content: [{ type: "thinking", thinking: "", signature: "c2ln" }, { type: "text", text: "Fine." }], stop_reason: "end_turn",
      usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 2, output_tokens: 42 } },
    tokens: [7, 42],
    cut: { content: [{ type: "text", text: "Half" }], stop_reason: "max_tokens" }, empty: { content: [], stop_reason: "max_tokens" },
    refused: { content: [], stop_reason: "refusal", stop_details: { type: "refusal", category: null, explanation: null } }
  },
  openai: {
    files: [picture, pdf, audio],
    path: "/responses", header: ["authorization", "Bearer k-1"],
    body: {
      model: "a-model", store: false, instructions: "Be brief.",
      input: [
        { role: "user", content: [{ type: "input_text", text: "Hello" }] }, { role: "assistant", content: "Hi" },
        { role: "user", content: [
          { type: "input_text", text: "Look" }, { type: "input_image", image_url: "data:image/png;base64,cG5n", detail: "auto" },
          { type: "input_file", filename: "b.pdf", file_data: "data:application/pdf;base64,cGRm" },
          { type: "input_audio", audio_url: "data:audio/mpeg;base64,bXAz" }, { type: "input_text", text: "Well?" }
        ] }
      ],
      max_output_tokens: 1000, reasoning: { effort: "low" }
    },
    withoutThinking: body => delete body.reasoning,
    answer: { object: "response", status: "completed", error: null, incomplete_details: null,
      output: [{ type: "reasoning", summary: [] }, { type: "message", role: "assistant", content: [{ type: "output_text", text: "Fine.", annotations: [] }] }],
      usage: { input_tokens: 7, output_tokens: 42, output_tokens_details: { reasoning_tokens: 30 }, total_tokens: 49 } },
    tokens: [7, 42],
    cut: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [{ type: "message", content: [{ type: "output_text", text: "Half" }] }] },
    empty: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [{ type: "reasoning", summary: [] }] },
    refused: { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "I cannot help with that." }] }] }
  },
  ollama: {
    files: [picture, { ...picture, bytes: Buffer.from("jpg"), type: "image/jpeg" }],
    path: "/api/chat", header: ["authorization", "Bearer k-1"],
    body: {
      model: "a-model", stream: false, think: "low",
      messages: [
        { role: "system", content: "Be brief." }, { role: "user", content: "Hello" }, { role: "assistant", content: "Hi" },
        { role: "user", content: "Look\n    [picture 1]\n    [picture 2]\nWell?", images: ["cG5n", "anBn"] }
      ],
      options: { num_ctx: 9999, num_predict: 1000 }
    },
    withoutThinking: body => delete body.think,
    answer: { model: "a-model", message: { role: "assistant", content: "Fine.", thinking: "Hm." }, done: true, done_reason: "stop", prompt_eval_count: 7, eval_count: 42 },
    tokens: [7, 42],
    cut: { message: { content: "Half" }, done: true, done_reason: "length" }, empty: { message: { content: "" }, done: true, done_reason: "length" }
  },
  compatible: {
    files: [picture, pdf, audio],
    path: "/chat/completions", header: ["authorization", "Bearer k-1"],
    body: {
      model: "a-model", max_tokens: 1000, reasoning_effort: "low",
      messages: [
        { role: "system", content: "Be brief." }, { role: "user", content: "Hello" }, { role: "assistant", content: "Hi" },
        { role: "user", content: [
          { type: "text", text: "Look" }, { type: "image_url", image_url: { url: "data:image/png;base64,cG5n" } },
          { type: "file", file: { filename: "b.pdf", file_data: "data:application/pdf;base64,cGRm" } },
          { type: "input_audio", input_audio: { data: "bXAz", format: "mp3" } }, { type: "text", text: "Well?" }
        ] }
      ]
    },
    withoutThinking: body => delete body.reasoning_effort,
    answer: { object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "<think>\nHm.\n</think>\n\nFine." }, finish_reason: "stop" }],
      usage: { prompt_tokens: 7, completion_tokens: 42, total_tokens: 49 } },
    tokens: [7, 42],
    cut: { choices: [{ message: { content: "Half" }, finish_reason: "length" }] }, empty: { choices: [{ message: { content: null }, finish_reason: "length" }] },
    refused: { choices: [{ message: { content: null, refusal: "I cannot help with that." }, finish_reason: "stop" }] }
  }
};

/** A model of a fake provider, asked once. */
async function ask(t, { provider = "gemini", files = [], config = {}, key = "k-1", next = [], until = Date.now() + 60_000 } = {}) {
  const fake = await FakeProvider.start(t, () => cases[provider].answer);
  fake.next.push(...next);
  const model = new Model({ name: "test", provider, model: "a-model", baseUrl: fake.url, thinking: "low", maxOutputTokens: 1000, contextTokens: 9999, accepts: null, ...config },
    { key: key === null ? null : new Secret(key), log: quiet });
  const answer = await model.ask(question(...files), { signal: AbortSignal.timeout(20_000), until }).catch(error => error);
  return { fake, model, answer };
}

for (const [provider, expected] of Object.entries(cases)) {
  test(`${provider}: the request has the documented shape, and the answer is read`, async t => {
    const { fake, answer } = await ask(t, { provider, files: expected.files });
    const [request] = fake.requests;
    assert.equal(`${request.method} ${request.path}`, `POST ${expected.path}`);
    for (const [name, value] of [expected.header, expected.more, ["content-type", "application/json"]].filter(Boolean)) assert.equal(request.headers[name], value);
    assert.deepEqual(request.body, expected.body);
    const [inputTokens, outputTokens] = expected.tokens;
    assert.deepEqual(answer, { text: "Fine.", inputTokens, outputTokens, stop: "end" });

    const plain = await ask(t, { provider, files: expected.files, config: { thinking: null } });
    const body = structuredClone(expected.body);
    expected.withoutThinking(body);
    assert.deepEqual(plain.fake.requests[0].body, body);
  });

  test(`${provider}: an answer that was cut, one that never began, and a refusal`, async t => {
    const cut = await ask(t, { provider, next: [{ body: expected.cut }] });
    assert.deepEqual([cut.answer.text, cut.answer.stop], ["Half", "length"]);
    const empty = await ask(t, { provider, next: [{ body: expected.empty }] });
    assert.equal(empty.answer.kind, "empty");
    assert.match(empty.answer.message, /maxOutputTokens was used up/);
    if (!expected.refused) return;
    const refused = await ask(t, { provider, next: [{ body: expected.refused }] });
    assert.equal(refused.answer.kind, "refused");
    assert.equal(refused.fake.requests.length, 1);
  });
}

const faults = {
  gemini: [
    // What the real service answers to a key that does not exist, tried on 25 December 2026. So are the ones marked below.
    [400, [{ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }], "key"],
    [401, { error: { code: "authentication" } }, "key"], [403, { error: { code: "permission_denied" } }, "key"], [402, { error: { code: "payment_required" } }, "paid"],
    [404, { error: { code: "model_not_found" } }, "model"], [429, { error: { code: "rate_limit_exceeded" } }, "busy"], [429, { error: { code: "quota_exceeded" } }, "quota"],
    [400, { error: { code: "safety" } }, "refused"], [400, { error: { code: "prohibited_content" } }, "refused"],
    [400, { error: { code: "parameter_unknown", message: "Unknown parameter 'x'." } }, "request"],
    [400, { error: { code: "invalid_request", message: "The input token count exceeds the maximum number of tokens allowed (1048576)." } }, "long"],
    [500, { error: { code: "api_error" } }, "busy"], [503, null, "busy"], [504, "<html>", "busy"]
  ],
  anthropic: [
    [401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, "key"], // tried
    [402, { error: { type: "billing_error" } }, "paid"], [403, { error: { type: "permission_error" } }, "key"], [404, { error: { type: "not_found_error" } }, "model"],
    [413, { error: { type: "request_too_large" } }, "long"], [429, { error: { type: "rate_limit_error" } }, "busy"],
    [429, { error: { type: "rate_limit_error", message: "You have reached your API usage limits: ...", details: { error_code: "enforced_spend_limit_reached" } } }, "paid"],
    [400, { error: { type: "invalid_request_error", message: "prompt is too long: 1000001 tokens > 1000000 maximum" } }, "long"],
    [400, { error: { type: "invalid_request_error", message: "You have reached your specified API usage limits." } }, "paid"],
    [400, { error: { type: "invalid_request_error", message: "effort: this model does not support it" } }, "request"],
    [500, { error: { type: "api_error" } }, "busy"], [529, { error: { type: "overloaded_error" } }, "busy"]
  ],
  openai: [
    [401, { error: { code: "invalid_api_key", type: "invalid_request_error", message: "Incorrect API key provided: not-a-re**-key." } }, "key"], // tried
    [404, { error: { code: "model_not_found", type: "invalid_request_error" } }, "model"], [429, { error: { code: "credit_balance_exhausted", type: "insufficient_quota" } }, "paid"],
    [429, { error: { code: "something_new", type: "insufficient_quota" } }, "paid"], [429, { error: { code: "project_spend_limit_exceeded" } }, "paid"],
    [429, { error: { code: "slow_down", type: "rate_limit_error" } }, "busy"], [400, { error: { code: "context_length_exceeded", type: "invalid_request_error" } }, "long"],
    [400, { error: { code: "invalid_prompt", message: "Your prompt was flagged as potentially violating our usage policy." } }, "refused"],
    [400, { error: { code: "invalid_prompt", message: "Unsupported role." } }, "request"], [400, { error: { code: "unsupported_parameter", message: "'reasoning.effort'" } }, "request"],
    [500, { error: { code: null, type: "server_error" } }, "busy"], [503, { error: { code: "server_is_overloaded" } }, "busy"]
  ],
  ollama: [
    [404, { error: "model 'nobody' not found" }, "model"], [401, { error: "unauthorized" }, "key"], [402, { error: "payment required" }, "paid"], [413, { error: "too large" }, "long"],
    [400, { error: "\"gemma3:4b\" does not support thinking" }, "request"], // tried
    [400, { error: "the prompt is longer than the context length currently available to the model; shorten the prompt, adjust the context length in settings, or use a model with a longer context length" }, "long"], // tried
    [400, { error: "request (4935 tokens) exceeds the available context size (2048 tokens), try increasing it" }, "long"], // tried
    [500, { error: "the model failed to generate a response" }, "busy"], [503, { error: "server busy, please try again.  maximum pending requests exceeded" }, "busy"]
  ],
  compatible: [
    [401, { error: { message: "Missing Authentication header", code: 401 } }, "key"], // tried
    [402, { error: { code: 402, message: "Insufficient credits", metadata: { error_type: "payment_required" } } }, "paid"],
    [403, { error: { code: 403, message: "flagged", metadata: { error_type: "content_policy_violation" } } }, "refused"], [403, { error: { code: 403, message: "", metadata: { error_type: "refusal" } } }, "refused"],
    [429, { error: { code: 429, message: "", metadata: { error_type: "rate_limit_exceeded" } } }, "busy"], [404, { error: "Model not found" }, "model"],
    [400, { object: "error", message: "This model's maximum context length is 4096 tokens. However, you requested 9000 tokens.", type: "BadRequestError", code: 400 }, "long"],
    [400, { error: { message: "This model does not support images", code: 400 } }, "request"], [502, "Bad gateway", "busy"]
  ]
};
for (const [provider, list] of Object.entries(faults)) test(`${provider}: each fault gets its kind`, () => {
  for (const [status, body, kind] of list) assert.equal(providers[provider].fault(status, body).kind, kind, `${status} ${JSON.stringify(body)}`);
});

test("a fault inside an answer with HTTP 200 is a fault", async t => {
  const failed = { status: "failed", error: { code: "server_error", message: "The model failed." }, output: [] };
  const openai = await ask(t, { provider: "openai", next: [{ body: failed }] });
  assert.equal(openai.answer.text, "Fine.");
  assert.equal(openai.fake.requests.length, 2);
  const inside = { choices: [{ message: { content: "Ha" }, finish_reason: "error", error: { code: 402, message: "Insufficient credits", metadata: { error_type: "payment_required" } } }] };
  assert.equal((await ask(t, { provider: "compatible", next: [{ body: inside }] })).answer.kind, "paid");
});

test("without a key none is sent", async t => {
  for (const provider of ["ollama", "compatible"]) assert.equal((await ask(t, { provider, key: null })).fake.requests[0].headers.authorization, undefined);
});

test("what a model takes: by its provider, by the configuration, and for Ollama by the model itself", async t => {
  const kinds = async (provider, config, next) => {
    const { fake, model } = await ask(t, { provider, config });
    fake.next.push(...next ?? []);
    fake.requests.length = 0;
    const accepts = Object.keys(await model.accepts(AbortSignal.timeout(5000)));
    return { accepts, requests: fake.requests, model };
  };
  assert.deepEqual((await kinds("gemini")).accepts, ["picture", "pdf", "audio"]);
  assert.deepEqual((await kinds("anthropic")).accepts, ["picture", "pdf"]);
  assert.deepEqual((await kinds("openai")).accepts, ["picture", "pdf"]);
  assert.deepEqual((await kinds("openai", { accepts: ["audio"] })).accepts, ["audio"]);
  assert.deepEqual((await kinds("compatible")).accepts, []);
  assert.deepEqual((await kinds("compatible", { accepts: ["picture"] })).accepts, ["picture"]);
  // Claude takes no audio, whatever the configuration says.
  assert.deepEqual((await kinds("anthropic", { accepts: ["audio", "pdf"] })).accepts, ["pdf"]);

  const seeing = await kinds("ollama", {}, [{ body: { capabilities: ["completion", "vision"] } }]);
  assert.deepEqual(seeing.accepts, ["picture"]);
  assert.deepEqual([seeing.requests[0].path, seeing.requests[0].body], ["/api/show", { model: "a-model" }]);
  await seeing.model.accepts(AbortSignal.timeout(5000));
  assert.equal(seeing.requests.length, 1, "asked once");
  assert.deepEqual((await kinds("ollama", {}, [{ body: { capabilities: ["completion"] } }])).accepts, []);
});

test("only what may work a moment later is tried again, and only while there is time", async t => {
  const busy = { status: 429, headers: { "Retry-After": "0" }, body: { error: { code: "rate_limit_exceeded", message: "slow down" } } };
  const twice = await ask(t, { next: [busy, busy] });
  assert.equal(twice.answer.text, "Fine.");
  assert.equal(twice.fake.requests.length, 3);
  const thrice = await ask(t, { next: [busy, busy, busy] });
  assert.equal(thrice.answer.kind, "busy");
  const daily = await ask(t, { next: [{ status: 429, body: { error: { code: "quota_exceeded", message: "" } } }] });
  assert.deepEqual([daily.answer.kind, daily.fake.requests.length], ["quota", 1]);
  const late = await ask(t, { next: [{ ...busy, headers: { "Retry-After": "30" } }], until: Date.now() + 20_000 });
  assert.deepEqual([late.answer.kind, late.fake.requests.length], ["busy", 1]);
  const told = await ask(t, { next: [{ ...busy, headers: { "x-should-retry": "false" } }] });
  assert.deepEqual([told.answer.kind, told.fake.requests.length], ["busy", 1]);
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

test("a message of the provider is cut, and long quotations are left out of it", () => {
  const { message } = new ProviderError({ kind: "request", code: "invalid_request", message: `Invalid value "${"private words ".repeat(10)}" at 'input[3]'. ${"x".repeat(500)}` }, { status: 400 });
  assert.match(message, /^HTTP 400, invalid_request, Invalid value "…" at 'input\[3\]'\. x+$/);
  assert.ok(message.length < 340);
});

// A provider's API on 127.0.0.1. It keeps every request and answers with what the test has planned.
import { createServer } from "node:http";

export class FakeProvider {
  constructor() {
    /** Every request: `{ method, path, headers, body }`. */
    this.requests = [];
    /** Answers for the next requests: `{ status, headers, body, afterMs }`, or "drop" for a connection that breaks. */
    this.next = [];
    /** The answer when nothing is planned: a function of the request that gives a body. */
    this.usual = () => ({});
  }

  /** @param {import("node:test").TestContext} t */
  static async start(t, usual) {
    const fake = new FakeProvider();
    if (usual) fake.usual = usual;
    fake.server = createServer((request, response) => fake.answer(request, response));
    await new Promise(resolve => fake.server.listen(0, "127.0.0.1", resolve));
    fake.url = `http://127.0.0.1:${fake.server.address().port}`;
    t.after(() => {
      fake.server.closeAllConnections();
      return new Promise(resolve => fake.server.close(resolve));
    });
    return fake;
  }

  async answer(request, response) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const kept = { method: request.method, path: request.url, headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString() || "null") };
    this.requests.push(kept);
    const planned = this.next.shift() ?? {};
    if (planned.afterMs) await new Promise(resolve => setTimeout(resolve, planned.afterMs));
    if (planned === "drop") return request.socket.destroy();
    const body = planned.body ?? (planned.status ? {} : this.usual(kept));
    response.writeHead(planned.status ?? 200, { "Content-Type": "application/json", ...planned.headers });
    response.end(typeof body === "string" ? body : JSON.stringify(body));
  }
}

/** An answer of Gemini's Interactions API, after the example in its reference. */
export const geminiAnswer = (text, more = {}) => ({
  id: "v1_example", object: "interaction", model: "gemini-helium", status: "completed",
  created: "2026-12-25T12:25:15Z", updated: "2026-12-25T12:25:15Z",
  steps: [{ type: "thought", signature: "c2lnbmF0dXJl" }, { type: "model_output", content: [{ type: "text", text }] }],
  usage: { total_cached_tokens: 0, total_input_tokens: 7, total_output_tokens: 20, total_thought_tokens: 22, total_tokens: 49, total_tool_use_tokens: 0 },
  ...more
});

/** All text of a request to Gemini, for tests that only look for a word in it. */
export const geminiText = ({ body }) => body.input.flatMap(({ content }) => content.map(part => part.text ?? `<${part.type}>`)).join("\n");

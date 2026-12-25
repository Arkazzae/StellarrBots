// One incoming webhook of a Stellarr instance, on 127.0.0.1, with the rules of the real one. For the bot's own
// connection the tests use the instance that comes with the SDK, `startTestInstance`.
import { createServer } from "node:http";

export class FakeStellarr {
  constructor() {
    this.id = "11111111-2222-3333-4444-555555555555";
    this.secret = "webhook-secret-kQ7dVx2LmN9pR4sT";
    /** What is in the channel. */
    this.messages = [];
    /** Every post, also those that were refused: `{ status, key, content }`. */
    this.posts = [];
    /** Answers for the next posts: a status, `{ status, headers }`, "drop" (stored, then no answer) or "lost" (no answer, not stored). */
    this.next = [];
    this.keys = new Map();
    this.gone = false;
  }

  static async start() {
    const fake = new FakeStellarr();
    fake.server = createServer((request, response) => fake.answer(request, response));
    await new Promise(resolve => fake.server.listen(0, "127.0.0.1", resolve));
    fake.url = `http://127.0.0.1:${fake.server.address().port}`;
    fake.webhook = `${fake.url}/api/webhooks/${fake.id}/${fake.secret}`;
    return fake;
  }

  stop() {
    this.server.closeAllConnections();
    return new Promise(resolve => this.server.close(resolve));
  }

  async answer(request, response) {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const key = request.headers["idempotency-key"];
    const post = { status: 0, key, content: null };
    this.posts.push(post);
    const reply = (status, headers = {}, text = "") => {
      post.status = status;
      response.writeHead(status, { "Content-Type": "application/problem+json", ...headers });
      response.end(text);
    };
    const known = request.method === "POST" && request.url === `/api/webhooks/${this.id}` && request.headers.authorization === `Bearer ${this.secret}`;
    if (!known || this.gone) return reply(404);
    if (request.headers["content-type"] !== "application/json") return reply(415);
    if (raw.length > 16 * 1024) return reply(413);
    let body;
    try { body = JSON.parse(raw); } catch { return reply(400); }
    post.content = body.content;
    const units = typeof body.content === "string" ? body.content.trim().length : 0;
    if (Object.keys(body).join() !== "content" || units < 1 || units > 2000) return reply(400, {}, '{"detail":"content"}');
    if (key !== undefined && !/^[\x21-\x7e]{1,64}$/.test(key)) return reply(400, {}, '{"detail":"Idempotency-Key"}');

    const planned = this.next.shift();
    if (planned === "lost") return request.socket.destroy();
    if (typeof planned === "number") return reply(planned);
    if (typeof planned === "object") return reply(planned.status, planned.headers);
    if (key !== undefined && this.keys.has(key)) return reply(this.keys.get(key) === body.content ? 204 : 409);
    if (key !== undefined) this.keys.set(key, body.content);
    this.messages.push(body.content);
    if (planned === "drop") return request.socket.destroy();
    return reply(204);
  }
}

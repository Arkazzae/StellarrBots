// The bot between two fake servers, moved by hand: `now` is a variable, and a step happens when a test asks for it.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../../src/config.js";
import { webhookDelivery } from "../../src/delivery/webhook.js";
import { Budget } from "../../src/github/budget.js";
import { GitHub, Reader } from "../../src/github/client.js";
import { Health } from "../../src/health.js";
import { createLog } from "../../src/log.js";
import { Outbox } from "../../src/outbox.js";
import { Poller } from "../../src/poller.js";
import { redactor, Secret } from "../../src/secret.js";
import { Store } from "../../src/store.js";
import { FakeGitHub } from "./fake-github.js";
import { FakeStellarr } from "./fake-stellarr.js";

export const minute = 60_000;
export const hour = 60 * minute;
export const repo = "example/repo";
export const githubToken = "github_pat_TESTTESTTESTTESTTESTTEST0123456789";

export class World {
  lines = [];

  /** @param {import("node:test").TestContext} t @param {object} [options] */
  static async create(t, { config = {}, token = githubToken, delivery } = {}) {
    const world = new World();
    // Noon on a Friday.
    world.now = Date.parse("2026-12-25T12:00:00Z");
    world.github = await FakeGitHub.start(() => world.now);
    world.stellarr = await FakeStellarr.start();
    world.folder = await mkdtemp(join(tmpdir(), "github-bot-"));
    world.token = token;
    world.delivery = delivery;
    world.config = parseConfig({ repositories: [{ name: repo }], batchSeconds: 0, ...config }, { token: token !== null });
    t.after(async () => {
      await world.github.stop();
      await world.stellarr.stop();
      await rm(world.folder, { recursive: true, force: true });
    });
    for (const { name } of world.config.repositories) world.github.repository(name);
    return world;
  }

  /** Starts the bot, or starts it again from what is on the disk. */
  async start() {
    const secrets = { github: this.token === null ? null : new Secret(this.token), webhook: new Secret(this.stellarr.webhook) };
    const now = () => this.now;
    const log = createLog({ redact: redactor(Object.values(secrets)), write: line => { this.lines.push(line); }, now });
    this.health = new Health();
    this.store = await Store.open(this.folder, { log, health: this.health });
    this.client = new GitHub({
      token: secrets.github, budget: new Budget({ perHour: this.config.requestsPerHour, used: this.store.state.requests, now }), log,
      api: this.github.url, now, timeoutMs: 2000, onTokenExpiry: at => { this.expiry = this.poller.tokenEnds(at); }
    });
    const delivery = this.delivery ?? webhookDelivery({ url: secrets.webhook, allowPlaintext: true, timeoutMs: 2000 });
    this.poller = new Poller({ store: this.store, reader: new Reader(this.client), config: this.config, health: this.health, log, now });
    this.outbox = new Outbox({ store: this.store, delivery, config: this.config, health: this.health, log, now });
    await this.poller.start();
    return this;
  }

  /** Asks GitHub everything that is due now. */
  async poll() {
    let next;
    do next = await this.poller.step(); while (next <= this.now);
    await this.expiry;
    return next;
  }

  /** Posts everything that can be posted, letting the pauses between messages pass. Longer waits are left to the test. */
  async deliver() {
    for (;;) {
      const next = await this.outbox.step();
      if (next - this.now > 3000) return next;
      this.now = Math.max(this.now, next);
    }
  }

  /** Lets time pass, then polls and delivers. Resolves with the messages that arrived. */
  async pass(ms) {
    this.now += ms;
    const before = this.stellarr.messages.length;
    await this.poll();
    await this.deliver();
    return this.stellarr.messages.slice(before);
  }

  /** The first start with nothing going on, so that a test sees only what it makes happen. */
  async watching() {
    await this.start();
    await this.pass(0);
    this.stellarr.messages.length = 0;
    this.github.requests.length = 0;
    return this;
  }

  state() { return readFile(join(this.folder, "state.json"), "utf8"); }
}

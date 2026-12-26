// The whole bot on the test instance of the SDK, in a voice channel of its own and with a clock that runs faster.
// The fast clock lets the queue and pause tests cover long tracks in a few seconds.
import assert from "node:assert/strict";
import { join } from "node:path";
import { startTestInstance } from "@stellarr/sdk/bots/testing";
import { startApp } from "../../src/app.js";
import { parseConfig } from "../../src/config.js";
import { createLog } from "../../src/log.js";
import { countRunning } from "../../src/programs.js";
import { redactor, Secret } from "../../src/secret.js";
import { connect } from "../../src/stellarr.js";
import { fastClock, FakeVoice } from "./fake-voice.js";
import { listen, sequence, writeOgg } from "./ogg.js";
import manifest from "../../stellarr.bot.json" with { type: "json" };
import { temporary } from "./tones.js";

export async function until(check, what, seconds = 15) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    const found = await check();
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(`waited in vain for ${what}`);
}

export class World {
  lines = [];
  #callers = [];

  /** @param {import("node:test").TestContext} t @param {{ config?: object, speed?: number, channels?: number }} [options] */
  static async create(t, { config = {}, speed = 5, channels = 1 } = {}) {
    const world = new World();
    world.t = t;
    world.config = config;
    world.clock = fastClock(speed);
    world.voice = new FakeVoice(world.clock);
    // These run in the order in which they are named, and the folder has to outlive the bot.
    t.after(async () => {
      await world.stop();
      await world.instance.close();
      assert.equal(countRunning(), 0, "no program is left behind");
    });
    world.instance = await startTestInstance({ manifest, channels });
    world.folder = await temporary(t);
    return world;
  }

  /** Starts the bot, or starts it again from what is on the disk. */
  async start({ realVoice = false } = {}) {
    const credential = new Secret(this.instance.connection.token);
    const log = createLog({ redact: redactor([credential]), write: line => { this.lines.push(line); } });
    this.app = await startApp({
      config: parseConfig(this.config), credential, instance: this.instance.connection.instance, allowPlaintext: true, dataDir: join(this.folder, "data"), healthPort: 0
    }, realVoice ? { log } : { log, clock: this.clock, connect: options => this.#connect(options) });
    await this.app.connected;
    return this;
  }

  async stop() {
    const { app } = this;
    this.app = null;
    await app?.stop();
  }

  async #connect({ onCall, commands, ...options }) {
    this.onCall = onCall;
    const bot = await connect({
      ...options, manifests: [manifest], onCall,
      commands: Object.fromEntries(Object.entries(commands).map(([name, handler]) => [name, call => this.#answered(handler, { ...call, ...this.#callers.shift() })]))
    });
    return {
      get state() { return bot.state; }, get destinations() { return bot.destinations; }, get features() { return bot.features; },
      closed: bot.closed, send: message => bot.send(message)
    };
  }

  /** What comes with a call: who it is, where they sit, and the way there, which closes a minute after the answer. */
  async #answered(handler, { sits, written, ...fields }) {
    let closes = Infinity;
    const call = {
      ...fields, voice: sits === null ? null : { channelId: sits }, message: null,
      joinVoice: async () => {
        assert.ok(this.clock.now() < closes, "the bot comes at most a minute after its answer");
        if (sits === null) throw Object.assign(new Error("not in a voice channel"), { code: "not_in_voice" });
        return this.voice.join(sits);
      },
      history: async () => {
        call.message = written;
        return { messages: [written], more: false, repliedTo: null };
      }
    };
    try { return await handler(call); }
    finally { closes = this.clock.now() + 60; }
  }

  /** A command of a member who sits in a voice channel. Resolves with the answer, or with why there is none. */
  async command(name, args = {}, { by = "ada", sits = "lounge" } = {}) {
    this.#callers.push({ actorId: by, sits });
    const { text, reason } = await this.instance.invoke(name, args);
    return text ?? `(${reason})`;
  }

  play(what, who) { return this.command("play", { what }, who); }

  /** The same for a message that names the bot. */
  async say(text, { by = "ada", name = "Ada", sits = "lounge" } = {}) {
    const { installationId, channelIds: [channelId] } = this.instance;
    const written = { id: "m1", text, author: { id: by, kind: "member", name, handle: by }, attachments: [], replyTo: null };
    const answer = await this.#answered(this.onCall, { installationId, channelId, messageId: "m1", trigger: "mention", actorId: by, sits, written });
    return typeof answer === "string" ? answer : `(${answer.reason})`;
  }

  get posted() { return this.instance.messages.map(({ text }) => text); }
  get session() { return this.voice.session; }

  /** Resolves when so much was heard in this session. */
  heard(seconds) { return until(() => this.session.seconds >= seconds, `${seconds} seconds of sound, with ${this.session.seconds} so far`); }

  /** Resolves when the bot has nothing more to play. */
  silent() { return until(() => this.session.title === null && this.session.titles.length > 0, "the end of the music"); }

  /** The tones that were heard, each with its length in seconds: [[440, 2], [660, 3]]. */
  tones(...among) { return sequence(listen(writeOgg(this.session.heard), among)); }
}

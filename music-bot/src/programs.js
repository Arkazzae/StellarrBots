// The outside programs: ffmpeg, ffprobe and yt-dlp. Each gets a list of arguments and no shell, an environment without
// secrets, limits, and an end: whatever happens, `stop()` or the end of the bot takes it down with all it has started.
import { spawn, spawnSync } from "node:child_process";
import { shorten } from "./text.js";

const megabyte = 1024 * 1024;

/** How much of what a program complains about is kept: enough for the last few lines. */
const complaint = 4000;

/** @type {Set<Program>} */
const running = new Set();
process.on("exit", () => running.forEach(program => program.kill()));

/** How many programs run now. A test looks here, and at the system, for ones that were forgotten. */
export const countRunning = () => running.size;

/** @type {boolean | undefined} */
let limited;
/** Whether `prlimit` is there, which is part of util-linux. Without it only the time and the output have a limit. */
export const canLimit = () => limited ??= spawnSync("prlimit", ["--version"], { stdio: "ignore" }).status === 0;

/** Nothing of the bot's own environment is passed on, since the credential may be in it. */
const environment = { PATH: process.env.PATH, HOME: "/tmp", LANG: "C.UTF-8" };

export class ProgramError extends Error {
  /** @param {string} name @param {string} message */
  constructor(name, message) {
    super(`${name}: ${message}`);
    this.name = "ProgramError";
  }
}

/**
 * @typedef {object} Limits
 * @property {number} memory The most memory of each process, in megabytes.
 * @property {number} cpu The most seconds of computing.
 */

export class Program {
  #said = "";

  /** @param {string} name @param {string[]} args @param {Limits & { cwd?: string }} options `cwd`: the folder it runs in. */
  constructor(name, args, { memory, cpu, cwd }) {
    this.name = name;
    const [command, ...rest] = canLimit()
      ? ["prlimit", `--data=${memory * megabyte}`, `--cpu=${Math.ceil(cpu)}`, "--core=0", "--nofile=256", "--", name, ...args]
      : [name, ...args];
    // Detached gives it a process group of its own, so that `kill` reaches what the program itself has started.
    const child = spawn(command, rest, { stdio: ["pipe", "pipe", "pipe"], env: environment, cwd, detached: true });
    this.child = child;
    this.stdin = child.stdin;
    this.stdout = child.stdout;
    running.add(this);
    // A program that ends early closes its side. That is no fault: its exit code says how it went.
    child.stdin.on("error", () => {});
    child.stderr.setEncoding("utf8").on("data", text => { this.#said = (this.#said + text).slice(-complaint); });
    /** Resolves once the system has let go of the process: with null when it went well, or with what was wrong. */
    this.ended = /** @type {Promise<ProgramError | null>} */ (new Promise(resolve => {
      const end = (/** @type {ProgramError | null} */ fault) => { running.delete(this); resolve(fault); };
      child.on("error", error => end(new ProgramError(name, /** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT" ? "not installed" : error.message)));
      child.on("exit", (code, signal) => {
        // What it said last may still be on its way.
        setImmediate(() => end(code === 0 ? null : new ProgramError(name, this.said || (signal ? `ended by ${signal}` : `exit code ${code}`))));
      });
    }));
  }

  /** The last line of its complaints, in one piece. */
  get said() {
    const lines = this.#said.split("\n").map(line => line.trim()).filter(Boolean);
    return shorten(lines.at(-1) ?? "", 300);
  }

  kill() {
    const { pid, exitCode, signalCode } = this.child;
    if (pid === undefined || exitCode !== null || signalCode !== null) return;
    try { process.kill(-pid, "SIGKILL"); } catch { /* it has just ended */ }
  }

  /** Takes it down and resolves when it is gone. */
  async stop() {
    this.kill();
    this.stdout.destroy();
    this.stdin.destroy();
    await this.ended;
  }
}

/**
 * Runs a program to its end and resolves with what it printed.
 * @param {string} name
 * @param {string[]} args
 * @param {Limits & { seconds: number, bytes: number, input?: AsyncIterable<Uint8Array>, signal?: AbortSignal }} options
 *   `seconds`: the most time it may take. `bytes`: the most it may print. `input`: read only as far as the program wants it.
 */
export async function run(name, args, { seconds, bytes, input, signal, ...limits }) {
  signal?.throwIfAborted();
  const program = new Program(name, args, limits);
  /** @type {ProgramError | null} */
  let broken = null;
  const breakOff = (/** @type {string} */ why) => { broken ??= new ProgramError(name, why); program.kill(); };
  const timer = setTimeout(() => breakOff(`not finished after ${seconds} seconds`), seconds * 1000);
  const abort = () => breakOff("stopped");
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const feeding = input ? feed(input, program) : program.stdin.end();
    const parts = [];
    let size = 0;
    for await (const part of program.stdout) {
      size += part.length;
      if (size > bytes) breakOff(`printed more than ${bytes} bytes`);
      else parts.push(part);
    }
    const fault = broken ?? await program.ended;
    await feeding;
    if (fault) throw fault;
    return Buffer.concat(parts).toString("utf8");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    await program.stop();
  }
}

/** Hands the input over until it ends or the program has had enough. @param {AsyncIterable<Uint8Array>} input @param {Program} program */
async function feed(input, { stdin, ended }) {
  let over = false;
  const end = ended.then(() => { over = true; });
  try {
    for await (const part of input) {
      if (over || stdin.destroyed) break;
      if (!stdin.write(part)) await Promise.race([new Promise(resolve => stdin.once("drain", resolve)), end]);
    }
  } catch { /* the program sees a short input and says what it makes of it */ }
  stdin.end();
}

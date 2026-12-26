import { setTimeout as delay } from "node:timers/promises";

/**
 * The parts of a stream, as long as each comes in time. The clock runs only while somebody waits for a part, so a
 * paused track is not taken for a dead connection.
 * @template T
 * @param {AsyncIterable<T>} source
 * @param {{ first: number, next: number, late: () => Error }} options The most seconds for the first part and for each later one.
 * @returns {AsyncGenerator<T, void, undefined>}
 */
export async function* inTime(source, { first, next, late }) {
  const parts = source[Symbol.asyncIterator]();
  let limit = first;
  try {
    for (;;) {
      const waiting = new AbortController();
      const part = parts.next();
      part.catch(() => {});
      const tooLate = delay(limit * 1000, null, { signal: waiting.signal }).then(() => { throw late(); });
      const result = await Promise.race([part, tooLate]).finally(() => waiting.abort());
      if (result.done) return;
      yield result.value;
      limit = next;
    }
  } finally {
    // Not awaited: a source that is stuck would keep us here.
    parts.return?.().catch(() => {});
  }
}

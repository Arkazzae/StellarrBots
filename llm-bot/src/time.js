export const second = 1000;
export const minute = 60 * second;
export const hour = 60 * minute;

/** @type {Map<string, Intl.DateTimeFormat>} */
const formats = new Map();

/**
 * The calendar day, "Friday, 25 December 2026", and the time of day, "14:32", in a time zone.
 * @param {number} at
 * @param {string} timeZone
 */
export function local(at, timeZone) {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone, hourCycle: "h23", weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit"
    });
    formats.set(timeZone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(at).map(part => [part.type, part.value]));
  return { day: `${parts.weekday}, ${parts.day} ${parts.month} ${parts.year}`, time: `${parts.hour}:${parts.minute}` };
}

/** @param {number} ms */
export const sleep = ms => new Promise(resolve => { setTimeout(resolve, ms); });

/**
 * A sleep that an abort ends early, with the reason of the abort.
 * @param {number} ms
 * @param {AbortSignal} signal
 */
export function sleepUnless(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(undefined); }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/**
 * A promise that is given up when the signal aborts, with the reason of the abort.
 * @template T
 * @param {Promise<T>} promise
 * @param {AbortSignal} signal
 * @returns {Promise<T>}
 */
export function unless(promise, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * What a promise resolves with, or null when that takes longer than `ms`.
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @returns {Promise<T | null>}
 */
export async function within(promise, ms) {
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  try { return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(resolve, ms, null); })]); }
  finally { clearTimeout(timer); }
}

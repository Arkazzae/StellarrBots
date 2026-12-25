export const second = 1000;
export const minute = 60 * second;
export const hour = 60 * minute;
export const day = 24 * hour;

/** @type {Map<string, Intl.DateTimeFormat>} */
const formats = new Map();

/** @param {number} at @param {string} timeZone */
function parts(at, timeZone) {
  let format = formats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-GB", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit"
    });
    formats.set(timeZone, format);
  }
  return Object.fromEntries(format.formatToParts(at).map(part => [part.type, part.value]));
}

/**
 * The calendar day and the minute of that day in a time zone.
 * @param {number} at
 * @param {string} timeZone
 */
export function local(at, timeZone) {
  const { year, month, day, hour, minute } = parts(at, timeZone);
  return { day: `${year}-${month}-${day}`, minute: Number(hour) * 60 + Number(minute) };
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * "Dec 25, 14:32". UTC is named, because it is what a bot runs on until somebody chooses a time zone, and few
 * readers live in it.
 * @param {number} at
 * @param {string} timeZone
 */
export function stamp(at, timeZone) {
  const { month, day, hour, minute } = parts(at, timeZone);
  return `${months[Number(month) - 1]} ${Number(day)}, ${hour}:${minute}${timeZone === "UTC" ? " UTC" : ""}`;
}

/** "14:32" as minutes of a day, or null. @param {unknown} text */
export function clockTime(text) {
  const match = typeof text === "string" ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/**
 * When the quiet hours that hold now are over, or null outside them.
 * @param {number} at
 * @param {{ from: number, to: number } | null} quiet Minutes of a day; `from` may be later than `to`, over midnight.
 * @param {string} timeZone
 */
export function quietUntil(at, quiet, timeZone) {
  if (!quiet) return null;
  const now = local(at, timeZone).minute;
  const inside = quiet.from < quiet.to ? now >= quiet.from && now < quiet.to : now >= quiet.from || now < quiet.to;
  if (!inside) return null;
  return at - (at % minute) + ((quiet.to - now + 24 * 60) % (24 * 60)) * minute;
}

/** "5 min ago" @param {number} at @param {number} now */
export function ago(at, now) {
  const past = now - at;
  if (past < minute) return "just now";
  if (past < hour) return `${Math.floor(past / minute)} min ago`;
  if (past < day) return `${Math.floor(past / hour)} h ago`;
  const days = Math.floor(past / day);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}

/** A sleep that something else can cut short. */
export class Pause {
  /** @type {(() => void) | null} */
  #end = null;
  #woken = false;

  /** Resolves after `ms`, or at once when `wake()` was called since the last sleep. @param {number} ms */
  async sleep(ms) {
    if (!this.#woken && ms > 0) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, ms);
        this.#end = () => { clearTimeout(timer); resolve(undefined); };
      });
      this.#end = null;
    }
    this.#woken = false;
  }

  wake() {
    this.#woken = true;
    this.#end?.();
  }
}

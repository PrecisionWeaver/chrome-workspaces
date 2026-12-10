// Used by the extension bundle — keep this free of Node imports.

/**
 * When a loop starts on its own: every so many minutes, or at set times of day (local time), on some days of the week.
 */
export type LoopSchedule = { every: number } | { at: string[]; days: number[] };

/** The shortest interval a loop can repeat at, so a typo cannot start one every minute. */
export const MIN_EVERY_MINUTES = 5;
export const MAX_EVERY_MINUTES = 7 * 24 * 60;
export const MAX_TIMES = 12;
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];
const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** Minutes in an interval written as `30m`, `2h` or `1d`; null for anything else. */
function minutes(text: string): number | null {
  const match = /^(\d{1,4})\s*([mhd])$/.exec(text.trim().toLowerCase());
  if (!match) return null;
  return Number(match[1]) * { m: 1, h: 60, d: 24 * 60 }[match[2] as 'm' | 'h' | 'd'];
}

const pad = (n: number) => String(n).padStart(2, '0');

function days(raw: unknown): number[] | null {
  if (raw === undefined || raw === 'daily') return ALL_DAYS;
  if (raw === 'weekdays') return WEEKDAYS;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const picked = raw.map((day) => (typeof day === 'string' ? DAY_NAMES.indexOf(day.trim().toLowerCase().slice(0, 3) as (typeof DAY_NAMES)[number]) : -1));
  if (picked.some((day) => day < 0)) return null;
  return [...new Set(picked)].sort();
}

/**
 * A schedule as written in the loops file: `{ "every": "2h" }`, or `{ "at": "09:00" }` or `{ "at": ["09:00", "14:30"] }`
 * with an optional `"days"` (`"weekdays"`, `"daily"`, or a list like `["mon", "thu"]`). Undefined when there is none;
 * null when it is there but cannot be read.
 */
export function parseSchedule(raw: unknown): LoopSchedule | null | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { every, at, days: rawDays } = raw as { every?: unknown; at?: unknown; days?: unknown };
  if (every !== undefined) {
    if (at !== undefined || rawDays !== undefined || typeof every !== 'string') return null;
    const length = minutes(every);
    return length !== null && length >= MIN_EVERY_MINUTES && length <= MAX_EVERY_MINUTES ? { every: length } : null;
  }
  const list = typeof at === 'string' ? [at] : at;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_TIMES) return null;
  const times: string[] = [];
  for (const time of list) {
    const match = typeof time === 'string' ? TIME.exec(time.trim()) : null;
    if (!match) return null;
    times.push(`${pad(Number(match[1]))}:${match[2]}`);
  }
  const on = days(rawDays);
  return on ? { at: [...new Set(times)].sort(), days: on } : null;
}

function listOf(words: string[]): string {
  return words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

function interval(length: number): string {
  if (length % (24 * 60) === 0) return length === 24 * 60 ? 'day' : `${length / (24 * 60)} days`;
  if (length % 60 === 0) return length === 60 ? 'hour' : `${length / 60} hours`;
  return `${length} minutes`;
}

/** A schedule in a few words, for a loop's outline: "every 2 hours", "at 09:00 on weekdays". */
export function describeSchedule(schedule: LoopSchedule): string {
  if ('every' in schedule) return `every ${interval(schedule.every)}`;
  const on =
    schedule.days.length === 7
      ? ''
      : schedule.days.join() === WEEKDAYS.join()
        ? ' on weekdays'
        : ` on ${listOf(schedule.days.map((day) => DAY_NAMES[day][0].toUpperCase() + DAY_NAMES[day].slice(1)))}`;
  return `at ${listOf(schedule.at)}${on}`;
}

/** The first time after `after` that the schedule names, in the machine's local time. */
export function nextAfter(schedule: LoopSchedule, after: Date): Date {
  if ('every' in schedule) return new Date(after.getTime() + schedule.every * 60_000);
  // Eight days covers every weekday, and a time today that is already past.
  for (let offset = 0; offset <= 8; offset++) {
    const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset);
    if (!schedule.days.includes(day.getDay())) continue;
    for (const time of schedule.at) {
      const [hours, mins] = time.split(':').map(Number);
      const slot = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, mins);
      if (slot > after) return slot;
    }
  }
  // Unreachable for a parsed schedule, which has at least one day and one time.
  return new Date(after.getTime() + 24 * 60 * 60_000);
}

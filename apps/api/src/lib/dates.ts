// Times are stored in UTC and shown in the tenant's timezone (coding-standards). When a tenant admin
// picks a calendar day to filter by, that day means midnight-to-midnight in the *tenant's* zone, so the
// conversion to UTC instants lives here instead of being repeated at each call site.

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** How far ahead of UTC the zone's wall clock is at `instant` (positive east of Greenwich). */
const zoneOffsetMs = (instant: number, timeZone: string): number => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(instant));

  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value);
  const wallClockAsUtc = Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
  // `formatToParts` has no sub-second precision, so compare against the instant truncated to the second.
  return wallClockAsUtc - Math.floor(instant / 1000) * 1000;
};

const parseDate = (isoDate: string): [number, number, number] => {
  const [year, month, day] = isoDate.split("-").map(Number) as [number, number, number];
  return [year, month, day];
};

/** The instant a calendar date (`YYYY-MM-DD`) begins in `timeZone`. */
export const startOfDayInTimeZone = (isoDate: string, timeZone: string): Date => {
  const [year, month, day] = parseDate(isoDate);
  const wallClockMidnight = Date.UTC(year, month - 1, day);

  // The offset depends on the instant being solved for, so refine once: the first guess can sit on the
  // wrong side of a daylight-saving change.
  const firstGuess = wallClockMidnight - zoneOffsetMs(wallClockMidnight, timeZone);
  return new Date(wallClockMidnight - zoneOffsetMs(firstGuess, timeZone));
};

/** The last millisecond of a calendar date (`YYYY-MM-DD`) in `timeZone` — inclusive upper bound for a date range. */
export const endOfDayInTimeZone = (isoDate: string, timeZone: string): Date => {
  const [year, month, day] = parseDate(isoDate);
  const nextDay = new Date(Date.UTC(year, month - 1, day) + MS_PER_DAY).toISOString().slice(0, 10);
  return new Date(startOfDayInTimeZone(nextDay, timeZone).getTime() - 1);
};

export type WallClock = {
  year: number;
  /** 1–12 */
  month: number;
  /** 1–31 */
  day: number;
  /** 0–23 */
  hour: number;
  minute: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
};

/** What a wall clock in `timeZone` reads at `instant` — how a cron schedule decides whether a minute is "due". */
export const wallClockInTimeZone = (instant: Date, timeZone: string): WallClock => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(instant);

  const part = (type: Intl.DateTimeFormatPartTypes): number => Number(parts.find((p) => p.type === type)?.value);
  const year = part("year");
  const month = part("month");
  const day = part("day");
  return {
    year,
    month,
    day,
    hour: part("hour"),
    minute: part("minute"),
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
  };
};

/** True if `timeZone` is a zone this runtime knows. */
export const isValidTimeZone = (timeZone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
};

// Calendar days (spec 33). A policy takes effect on a day, not at an instant, so these are `YYYY-MM-DD` strings;
// Prisma reads and writes a `@db.Date` column as the UTC midnight of that day.

/** The `YYYY-MM-DD` of a `@db.Date` value. */
export const isoDateOf = (date: Date): string => date.toISOString().slice(0, 10);

/** The value to write into a `@db.Date` column for a `YYYY-MM-DD`. */
export const dateOfIso = (isoDate: string): Date => new Date(`${isoDate}T00:00:00.000Z`);

export const addDaysToIso = (isoDate: string, days: number): string =>
  isoDateOf(new Date(dateOfIso(isoDate).getTime() + days * MS_PER_DAY));

/** Whole days from `fromIso` to `toIso` (negative when `toIso` is earlier). */
export const daysBetweenIso = (fromIso: string, toIso: string): number =>
  Math.round((dateOfIso(toIso).getTime() - dateOfIso(fromIso).getTime()) / MS_PER_DAY);

/** Today's date on the wall clock of `timeZone` — "today" for a tenant is never the server's or the browser's. */
export const todayInTimeZone = (timeZone: string, now: Date = new Date()): string => {
  const { year, month, day } = wallClockInTimeZone(now, timeZone);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

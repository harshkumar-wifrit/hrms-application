// Five-field cron (minute hour day-of-month month day-of-week), read in an IANA time zone. Supports `*`, lists
// (`1,15`), ranges (`1-5`), steps (`*/10`, `0-30/5`) and, as in Vixie cron, day-of-week 7 for Sunday. No names
// (`MON`, `JAN`), no `@daily`, no seconds: schedules are written by developers in migrations and seeds, so the
// strictness costs nothing and a typo fails loudly.
import { isValidTimeZone, wallClockInTimeZone } from "../lib/dates.js";

export class CronError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CronError";
  }
}

export type CronSchedule = {
  minutes: ReadonlySet<number>;
  hours: ReadonlySet<number>;
  daysOfMonth: ReadonlySet<number>;
  months: ReadonlySet<number>;
  daysOfWeek: ReadonlySet<number>;
  /** False when the field is `*` (or starts with `*`), which is what decides how day-of-month and day-of-week combine. */
  domRestricted: boolean;
  dowRestricted: boolean;
};

const parseNumber = (text: string, name: string): number => {
  if (!/^\d+$/.test(text)) throw new CronError(`Cron ${name}: '${text}' is not a number`);
  return Number(text);
};

const parseField = (text: string, name: string, min: number, max: number): Set<number> => {
  const values = new Set<number>();
  for (const item of text.split(",")) {
    if (item === "") throw new CronError(`Cron ${name}: empty list item in '${text}'`);
    const [range = "", stepText, ...rest] = item.split("/");
    if (rest.length > 0) throw new CronError(`Cron ${name}: '${item}' has more than one step`);
    const step = stepText === undefined ? 1 : parseNumber(stepText, name);
    if (step < 1) throw new CronError(`Cron ${name}: step must be at least 1`);

    let from: number;
    let to: number;
    if (range === "*") {
      from = min;
      to = max;
    } else if (range.includes("-")) {
      const [start = "", end = "", ...extra] = range.split("-");
      if (extra.length > 0) throw new CronError(`Cron ${name}: '${range}' is not a range`);
      from = parseNumber(start, name);
      to = parseNumber(end, name);
    } else {
      from = parseNumber(range, name);
      // `5/10` means "from 5, every 10", up to the field's maximum.
      to = stepText === undefined ? from : max;
    }
    if (from < min || to > max || from > to) {
      throw new CronError(`Cron ${name}: '${item}' is outside ${min}-${max}`);
    }
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
};

export const parseCron = (expression: string): CronSchedule => {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new CronError(`A cron expression has five fields (minute hour day month weekday), got ${fields.length}`);
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields as [string, string, string, string, string];

  const daysOfWeek = parseField(dayOfWeek, "day-of-week", 0, 7);
  // 7 is Sunday too.
  if (daysOfWeek.delete(7)) daysOfWeek.add(0);

  return {
    minutes: parseField(minute, "minute", 0, 59),
    hours: parseField(hour, "hour", 0, 23),
    daysOfMonth: parseField(dayOfMonth, "day-of-month", 1, 31),
    months: parseField(month, "month", 1, 12),
    daysOfWeek,
    domRestricted: !dayOfMonth.startsWith("*"),
    dowRestricted: !dayOfWeek.startsWith("*"),
  };
};

/** Throws a `CronError` naming the problem if the expression or the zone is unusable. */
export const validateSchedule = (cron: string, timeZone: string): void => {
  parseCron(cron);
  if (!isValidTimeZone(timeZone)) throw new CronError(`'${timeZone}' is not a time zone`);
};

/** Does the wall clock in `timeZone` read a time this schedule fires at, at `instant` (to the minute)? */
export const cronMatches = (schedule: CronSchedule, instant: Date, timeZone: string): boolean => {
  const clock = wallClockInTimeZone(instant, timeZone);
  if (!schedule.minutes.has(clock.minute) || !schedule.hours.has(clock.hour) || !schedule.months.has(clock.month)) return false;

  const dayOfMonthMatches = schedule.daysOfMonth.has(clock.day);
  const dayOfWeekMatches = schedule.daysOfWeek.has(clock.weekday);
  // Cron's one oddity: when both day fields are restricted, either may match; otherwise the restricted one decides.
  return schedule.domRestricted && schedule.dowRestricted ? dayOfMonthMatches || dayOfWeekMatches : dayOfMonthMatches && dayOfWeekMatches;
};

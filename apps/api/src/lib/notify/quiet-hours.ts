// Quiet hours (spec 45, PRD §6.3 "Quiet hours respected for non-urgent items"). Pure functions: when a non-urgent
// email falls inside a quiet window, the instant the window ends on the tenant's wall clock. Every time is "HH:MM" in
// the tenant's time zone; every instant is UTC. DST-safe: built on lib/dates.ts and checked against New York and London
// changes in quiet-hours.test.ts.
import { TIME_OF_DAY, type QuietHoursMode } from "@hrms/shared";
import { addDaysToIso, wallClockInTimeZone } from "../dates.js";

/** "HH:MM" on a 24-hour clock, tenant-local. May cross midnight (21:00–08:00). */
export type QuietWindow = { from: string; to: string };

/** Minutes after local midnight, or throws for anything that is not "HH:MM". */
export const minutesOf = (value: string): number => {
  const match = TIME_OF_DAY.exec(value);
  if (!match) throw new Error(`'${value}' is not a time like 21:00`);
  return Number(match[1]) * 60 + Number(match[2]);
};

/** Null when the window is usable; otherwise why not. */
export const validateQuietWindow = (window: QuietWindow): string | null => {
  try {
    if (minutesOf(window.from) === minutesOf(window.to)) return "Start and end must be different times";
  } catch (err) {
    return (err as Error).message;
  }
  return null;
};

export type CompanyQuietHours = { enabled: boolean } & QuietWindow;
export type UserQuietHours = { mode: QuietHoursMode; from: string | null; to: string | null };

/**
 * The window that applies to one user: their own (`custom`), none (`off`), or the company's when they follow it and
 * it is switched on. A malformed custom window (which the API and a CHECK both refuse) falls back to the company's.
 */
export const effectiveQuietWindow = (company: CompanyQuietHours, user: UserQuietHours | null): QuietWindow | null => {
  if (user?.mode === "off") return null;
  if (user?.mode === "custom" && user.from && user.to && validateQuietWindow({ from: user.from, to: user.to }) === null) {
    return { from: user.from, to: user.to };
  }
  if (!company.enabled || validateQuietWindow(company) !== null) return null;
  return { from: company.from, to: company.to };
};

const MS_PER_MINUTE = 60_000;

/**
 * The instant a wall-clock time on a date happens in `timeZone`, with Temporal's "compatible" rule: a time skipped by a
 * spring-forward change resolves to the same distance after the gap (02:30 → 03:30); a time that happens twice in a
 * fall-back change resolves to the earlier one.
 */
export const instantOfWallTime = (isoDate: string, minuteOfDay: number, timeZone: string): Date => {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  const target = Date.UTC(y, m - 1, d, Math.floor(minuteOfDay / 60), minuteOfDay % 60);
  const offsetAt = (instant: number): number => {
    const c = wallClockInTimeZone(new Date(instant), timeZone);
    return Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute) - Math.floor(instant / MS_PER_MINUTE) * MS_PER_MINUTE;
  };
  // The offsets in force a day either side bracket any change on this date.
  const before = offsetAt(target - 24 * 60 * MS_PER_MINUTE);
  const after = offsetAt(target + 24 * 60 * MS_PER_MINUTE);
  const candidates = [...new Set([before, after])]
    .map((offset) => target - offset)
    .filter((instant) => offsetAt(instant) === target - instant)
    .sort((a, b) => a - b);
  if (candidates.length > 0) return new Date(candidates[0]!); // exists (twice → the earlier)
  // Skipped: read it with the offset from before the change, which lands after the gap.
  return new Date(target - before);
};

const isoOf = (c: { year: number; month: number; day: number }): string =>
  `${String(c.year).padStart(4, "0")}-${String(c.month).padStart(2, "0")}-${String(c.day).padStart(2, "0")}`;

/** The tenant-local date and minute of the day at `instant`. */
export const localDateAndMinute = (instant: Date, timeZone: string): { date: string; minute: number } => {
  const clock = wallClockInTimeZone(instant, timeZone);
  return { date: isoOf(clock), minute: clock.hour * 60 + clock.minute };
};

/**
 * If `instant` is inside the quiet window (start inclusive, end exclusive) on the tenant's wall clock, the instant the
 * window ends; otherwise null. An overnight window (from > to) ends on the next local day when the instant is in its
 * evening part.
 */
export const quietWindowEnd = (instant: Date, window: QuietWindow, timeZone: string): Date | null => {
  const from = minutesOf(window.from);
  const to = minutesOf(window.to);
  if (from === to) return null;
  const { date: today, minute: now } = localDateAndMinute(instant, timeZone);

  if (from < to) return now >= from && now < to ? instantOfWallTime(today, to, timeZone) : null;
  if (now >= from) return instantOfWallTime(addDaysToIso(today, 1), to, timeZone);
  if (now < to) return instantOfWallTime(today, to, timeZone);
  return null;
};

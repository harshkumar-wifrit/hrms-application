// Pure date rules for holiday calendars (spec 48). Every date here is a tenant calendar day as `YYYY-MM-DD`: no time
// zone, no instant, so nothing can shift a holiday by a day. "Today" is computed once, on the tenant's clock
// (`tenantToday`), by the caller.
import { addDaysToIso, dateOfIso, isoDateOf } from "../../lib/dates.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The longest range `holidaysBetween` answers in one call (two years, leap days included). */
export const MAX_RANGE_DAYS = 732;

/** True for a real calendar day in `YYYY-MM-DD` (rejects `2027-02-29`, `2026-13-01`, `2026-04-31`). */
export const isIsoDate = (value: string): boolean => {
  if (!ISO_DATE.test(value)) return false;
  const date = dateOfIso(value);
  // An impossible month gives an invalid Date (`toISOString` would throw); an impossible day rolls over.
  return !Number.isNaN(date.getTime()) && isoDateOf(date) === value;
};

export const yearOf = (isoDate: string): number => Number(isoDate.slice(0, 4));
export const yearStart = (year: number): string => `${String(year).padStart(4, "0")}-01-01`;
export const yearEnd = (year: number): string => `${String(year).padStart(4, "0")}-12-31`;

/** Every day from `from` to `to`, both included. */
export const eachDay = (from: string, to: string): string[] => {
  const days: string[] = [];
  for (let day = from; day <= to; day = addDaysToIso(day, 1)) days.push(day);
  return days;
};

/** Inclusive ranges overlap. */
export const rangesOverlap = (a: { from: string; to: string }, b: { from: string; to: string }): boolean => a.from <= b.to && b.from <= a.to;

/** `1 Jan 2027`, the way the rest of the product writes a day. */
export const formatDay = (isoDate: string): string =>
  dateOfIso(isoDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

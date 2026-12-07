// Display helpers for "My Shift & Roster" (spec 49, ESS). Days are calendar dates (`YYYY-MM-DD`), so they are formatted in UTC
// and never move to another day with the browser's or the server's clock. Pure functions only, so they are unit-tested.
import { formatMinutes, type MyRosterDay, type MyRosterTiming } from "@hrms/shared";

export type RosterView = "week" | "month";

const DAY_MONTH = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const WEEKDAY = new Intl.DateTimeFormat("en-IN", { weekday: "long", timeZone: "UTC" });
const MONTH_YEAR = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

const asUtc = (isoDate: string): Date => new Date(`${isoDate}T00:00:00.000Z`);

/** `7 Dec` */
export const formatDayMonth = (isoDate: string): string => DAY_MONTH.format(asUtc(isoDate));

/** `Monday` */
export const formatWeekday = (isoDate: string): string => WEEKDAY.format(asUtc(isoDate));

/** `December 2026` — the heading of a month view. */
export const formatMonthYear = (isoDate: string): string => MONTH_YEAR.format(asUtc(isoDate));

/** `09:00 – 18:00`, marked when the shift ends after midnight. */
export const formatTiming = (timing: MyRosterTiming | null): string | null => {
  if (!timing) return null;
  return `${timing.startTime} – ${timing.endTime}${timing.crossesMidnight ? " (ends next day)" : ""}`;
};

/** `8 h`, `8 h 30 min`; a working-hours figure that is not known is shown as a dash. */
export const formatWorkingHours = (minutes: number | null): string => (minutes === null ? "—" : formatMinutes(minutes));

/** `No break` for zero, else the break length. */
export const formatBreak = (minutes: number | null): string => {
  if (minutes === null) return "—";
  return minutes === 0 ? "No break" : formatMinutes(minutes);
};

/** The label for a shift kind. A flexible shift is worked inside a window, a rotation follows a cycle of shifts. */
export const kindLabel = (kind: "fixed" | "flexible" | "rotation"): string =>
  kind === "fixed" ? "Fixed shift" : kind === "flexible" ? "Flexible shift" : "Rotation";

/** Calendar-day arithmetic in UTC. */
export const addDays = (isoDate: string, days: number): string => {
  const next = new Date(asUtc(isoDate).getTime() + days * 86_400_000);
  return next.toISOString().slice(0, 10);
};

/**
 * The date to ask for when moving one period back or forward. Any date inside the period works (the server works out the
 * whole week or month from it), so week steps move seven days and month steps move from the edge of the shown month.
 */
export const stepAnchor = (view: RosterView, from: string, to: string, direction: -1 | 1): string => {
  if (view === "week") return addDays(from, 7 * direction);
  return direction < 0 ? addDays(from, -1) : addDays(to, 1);
};

/** The `date` query for the roster read, or nothing for "today" (the server's default). */
export const rosterPath = (view: RosterView, anchor: string | null): string =>
  `/api/roster/me?view=${view}${anchor ? `&date=${anchor}` : ""}`;

export type DayBadge = { label: string; tone: "scheduled" | "off" | "holiday" | "adjusted" | "missing" };

/**
 * The status badge for one day. A holiday or a one-day change is said in words, because a shift can still stand on a
 * holiday. A day with no shift and no holiday is "Not scheduled"; it is never assumed to be a weekly off.
 */
export const dayBadges = (day: MyRosterDay): DayBadge[] => {
  const badges: DayBadge[] = [];
  if (day.status === "scheduled") badges.push({ label: "Scheduled", tone: "scheduled" });
  else if (day.status === "off") badges.push({ label: "Day off", tone: "off" });
  else badges.push({ label: "Not scheduled", tone: "missing" });
  if (day.holiday) badges.push({ label: day.holiday.name ? `Holiday: ${day.holiday.name}` : "Holiday", tone: "holiday" });
  if (day.adjusted) badges.push({ label: "Changed", tone: "adjusted" });
  return badges;
};

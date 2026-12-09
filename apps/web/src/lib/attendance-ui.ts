// Presentation helpers for the attendance register, live view, exceptions and punch review. Stored values (statuses, flags,
// activities, exception types) never change here; this file only decides how they are worded, coloured and formatted.
// Dates and times always use the tenant's timezone, never the browser's.
import { flagLabel } from "./attendance-flag-labels";

export type Tone = "success" | "warning" | "danger" | "info" | "neutral";

const STATUS_LABELS: Record<string, string> = {
  present: "Present",
  late: "Late",
  half_day: "Half day",
  absent: "Absent",
  missing_punch: "Missing punch",
  on_leave: "On leave",
  holiday: "Holiday",
  weekly_off: "Weekly off",
  corrected: "Corrected",
};

// Short labels for the monthly grid, where width is scarce. Same statuses, shorter words.
const STATUS_SHORT_LABELS: Record<string, string> = {
  present: "Present",
  late: "Late",
  half_day: "Half",
  absent: "Absent",
  missing_punch: "Missing",
  on_leave: "Leave",
  holiday: "Holiday",
  weekly_off: "Off",
  corrected: "Corrected",
};

const STATUS_TONES: Record<string, Tone> = {
  present: "success",
  late: "warning",
  half_day: "warning",
  absent: "danger",
  missing_punch: "danger",
  on_leave: "info",
  holiday: "info",
  weekly_off: "neutral",
  corrected: "info",
};

export const DAY_STATUSES = ["present", "late", "half_day", "absent", "missing_punch", "on_leave", "holiday", "weekly_off", "corrected"] as const;

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? sentence(status);
}

export function statusShortLabel(status: string): string {
  return STATUS_SHORT_LABELS[status] ?? sentence(status);
}

export function statusTone(status: string): Tone {
  return STATUS_TONES[status] ?? "neutral";
}

// Day-level flags written by the attendance evaluator (spec 50). The filter vocabulary lives in the register page.
const DAY_FLAG_LABELS: Record<string, string> = {
  late: "Late",
  late_cutoff: "Late cut-off",
  early_exit: "Early exit",
  missing_check_in: "Missing clock in",
  missing_check_out: "Missing clock out",
  hr_corrected: "HR corrected",
  regularization_approved: "Regularization approved",
  worked_on_holiday: "Worked on holiday",
  worked_on_weekly_off: "Worked on weekly off",
  partial_leave: "Partial leave",
  duplicate_punch_merged: "Duplicate punch merged",
  incomplete_break: "Incomplete break",
  flex_arrival_compensated: "Flex arrival compensated",
};

export function dayFlagLabel(flag: string): string {
  return DAY_FLAG_LABELS[flag] ?? sentence(flag);
}

const ACTIVITY_TONES: Record<string, Tone> = {
  clocked_in: "success",
  clocked_out: "info",
  on_break: "warning",
  not_clocked_in: "neutral",
};

export function activityTone(activity: string): Tone {
  return ACTIVITY_TONES[activity] ?? "neutral";
}

const EXCEPTION_TYPE_LABELS: Record<string, string> = {
  missing_punch: "Missing punch",
  late_arrival: "Late arrival",
  employee_reported_error: "Reported error",
};

// A punch exception carries its review flags as one comma-separated string; each flag gets its own label.
export function exceptionTypeLabels(type: string): string[] {
  return type.split(",").map((part) => part.trim()).filter(Boolean).map((part) => EXCEPTION_TYPE_LABELS[part] ?? flagLabel(part));
}

const EXCEPTION_STATE_LABELS: Record<string, string> = { unreviewed: "Pending review", open: "Open" };

export function exceptionStateLabel(state: string): string {
  return EXCEPTION_STATE_LABELS[state] ?? sentence(state);
}

export function exceptionStateTone(state: string): Tone {
  return state === "unreviewed" ? "warning" : state === "open" ? "danger" : "neutral";
}

/** "2026-12-09" → "09 Dec 2026". A calendar date has no timezone, so it is formatted in UTC to avoid a day shift. */
export function dateLabel(isoDate: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" })
    .format(new Date(`${isoDate}T00:00:00Z`));
}

/** An instant shown as a time of day in the given zone: "05:00 PM". */
export function timeLabel(instant: string | Date, zone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "2-digit", minute: "2-digit", hour12: true }).format(new Date(instant));
}

/** An instant shown as a calendar date in the given zone: "09 Dec 2026". */
export function instantDateLabel(instant: string | Date, zone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "2-digit", month: "short", year: "numeric" }).format(new Date(instant));
}

/** Today's calendar date (YYYY-MM-DD) in the tenant's timezone. */
export function todayIn(zone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** The first day of the tenant's current month (YYYY-MM-DD). */
export function firstOfMonthIn(zone: string, now: Date = new Date()): string {
  return `${todayIn(zone, now).slice(0, 7)}-01`;
}

/** Moves a calendar date (YYYY-MM-DD) by whole days. Pure calendar arithmetic, so no timezone is involved. */
export function shiftDate(isoDate: string, days: number): string {
  const value = new Date(`${isoDate}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Minutes as "7h 30m". */
export function durationLabel(minutes: number): string {
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1]?.[0] ?? "" : "";
  return `${first}${last}`.toUpperCase();
}

function sentence(value: string): string {
  const text = value.replaceAll("_", " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

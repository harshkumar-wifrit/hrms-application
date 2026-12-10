import type { PolicyField } from "./policy-format";
import type { PolicyFormValues } from "./policy-format";

// Pure presentation rules for the attendance policy pages (spec 50): which fields show, how they group, how values read in
// plain words, and when the form counts as changed. No React and no API here, so the rules are unit-tested.

/** Attendance policies are written in a centered dialog (spec 50), listed under Attendance & Leave → Shifts & Policies. */
export const ATTENDANCE_POLICY_TYPES: readonly string[] = ["attendance_rules", "attendance_period", "regularization"];
export const isAttendancePolicyType = (type: string): boolean => ATTENDANCE_POLICY_TYPES.includes(type);

export const ATTENDANCE_NOUN: Record<string, string> = { attendance_rules: "Attendance Policy", attendance_period: "Attendance Period", regularization: "Regularization Rules" };
export const ATTENDANCE_BACK: Record<string, string> = { attendance_rules: "Attendance Rules", attendance_period: "Attendance Period", regularization: "Regularization Rules" };

export type FieldSection = { title: string | null; fields: PolicyField[] };

export const RULE_SECTIONS: Array<{ title: string; fields: string[] }> = [
  { title: "General", fields: ["policyName", "description"] },
  { title: "Working Hours", fields: ["fullDayMinutes", "halfDayMinutes"] },
  { title: "Late Arrival & Early Exit", fields: ["lateGraceMinutes", "halfDayIfLateBeyondMinutes", "earlyExitGraceMinutes"] },
  { title: "Flexible Arrival", fields: ["flexibleArrivalEnabled", "flexibleArrivalMaxMinutes", "flexibleArrivalSameDayRequired", "flexibleArrivalExtendCheckout", "flexibleArrivalHalfDayCutoffMinutes", "incompleteCompensationAction"] },
  { title: "Breaks", fields: ["breakMode"] },
  { title: "Weekly Offs", fields: ["weeklyOffMode", "weeklyOffDays", "monthlyOffPatterns"] },
  { title: "Rounding", fields: ["roundingMode", "roundingIntervalMinutes"] },
  { title: "Punch Settings", fields: ["singlePunchHandling", "webPunchEnabled", "geofenceMode", "maxOfflineHours"] },
  { title: "Clock In & Clock Out", fields: ["earlyClockInMinutes", "autoClockOutMinutes"] },
];

export function policyFieldSections(type: string, fields: PolicyField[]): FieldSection[] {
  if (type === "regularization") return [{ title: "Request limits and eligibility", fields }];
  if (type === "attendance_rules") {
    return RULE_SECTIONS.map((section) => ({ title: section.title, fields: fields.filter((field) => section.fields.includes(field.name)) })).filter((section) => section.fields.length > 0);
  }
  if (type === "attendance_period") {
    // The period form shows only what it needs: name, where it applies, date, cycle and lock.
    const general = fields.filter((field) => field.name === "policyName");
    const period = fields.filter((field) => field.name === "cycleStartDay" || field.name === "lockAfterDays");
    return [
      ...(general.length ? [{ title: "General", fields: general }] : []),
      ...(period.length ? [{ title: "Attendance Period", fields: period }] : []),
    ];
  }
  return [{ title: null, fields }];
}

/** Conditional fields: a setting appears only while the feature it belongs to is switched on. */
export function isVisiblePolicyField(type: string, name: string, values: PolicyFormValues): boolean {
  if (type !== "attendance_rules") return true;
  if (name.startsWith("flexibleArrival") && name !== "flexibleArrivalEnabled" && values.flexibleArrivalEnabled !== true) return false;
  if (name === "incompleteCompensationAction" && (values.flexibleArrivalEnabled !== true || values.flexibleArrivalSameDayRequired !== true)) return false;
  if (name === "weeklyOffDays" && values.weeklyOffMode !== "fixed_weekdays") return false;
  if (name === "monthlyOffPatterns" && values.weeklyOffMode !== "monthly_pattern") return false;
  if (name === "roundingIntervalMinutes" && values.roundingMode === "none") return false;
  return true;
}

const DURATION_FIELDS: readonly string[] = ["fullDayMinutes", "halfDayMinutes", "earlyClockInMinutes", "autoClockOutMinutes"];
export const isDurationField = (type: string, name: string): boolean => type === "attendance_rules" && DURATION_FIELDS.includes(name);

/** Plain-language labels for stored option values. Unknown values are title-cased, never shown raw. */
export const optionLabel = (value: string, fieldName?: string): string => {
  if (fieldName === "breakMode") {
    return value === "none" ? "No break deduction" : value === "fixed" ? "Fixed break from shift" : "Tracked breaks";
  }
  if (fieldName === "weeklyOffMode" && value === "none") return "No fixed weekly off";
  if (fieldName === "roundingMode" && value === "none") return "None";
  if (fieldName === "incompleteCompensationAction") {
    return value === "standard_rules" ? "Use standard attendance rules" : value === "half_day" ? "Mark as half day" : "Mark absent";
  }
  const labels: Record<string, string> = {
    standard_rules: "Use standard attendance rules",
    absent: "Mark absent",
    fixed_weekdays: "Fixed weekdays",
    monthly_pattern: "Monthly weekday pattern",
    roster: "Roster-based",
    none: "No fixed weekly off",
    nearest: "Nearest interval",
    floor: "Round down",
    ceil: "Round up",
    tracked: "Tracked breaks",
    fixed: "Fixed break from shift",
    off: "Off",
    flag: "Flag for review",
    on: "Enabled",
  };
  if (labels[value]) return labels[value];
  return value.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
};

/** Minutes as hours for display, e.g. 480 → "8 h", 270 → "4 h 30 min", 30 → "30 min", 0 → "0 min". Non-numbers show a dash. */
export const minutesText = (total: unknown): string => {
  if (total === "" || total === null || total === undefined) return "—";
  const value = Number(total);
  if (!Number.isFinite(value)) return "—";
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  if (hours === 0) return `${rest} min`;
  return `${hours} h${rest ? ` ${rest} min` : ""}`;
};

/** The cycle settings as numbers, when they are valid enough to preview the period; otherwise null (nothing is previewed). */
export function periodPreviewInput(from: string, cycleStartDay: unknown, lockAfterDays: unknown): { from: string; cycleStartDay: number; lockAfterDays: number } | null {
  const start = Number(cycleStartDay);
  const lock = Number(lockAfterDays);
  const valid =
    /^\d{4}-\d{2}-\d{2}$/.test(from) &&
    Number.isInteger(start) && start >= 1 && start <= 28 &&
    Number.isInteger(lock) && lock >= 0 && lock <= 90;
  return valid ? { from, cycleStartDay: start, lockAfterDays: lock } : null;
}

/** Whether the form holds anything other than what it opened with. */
export const hasUnsavedChanges = (opened: string, current: string): boolean => opened !== current;

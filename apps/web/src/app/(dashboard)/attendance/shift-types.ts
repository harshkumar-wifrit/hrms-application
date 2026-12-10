// Spec 49: the shapes the shift and roster API returns, as the screens read them (see apps/api/src/modules/shifts/openapi.ts).
import type { ShiftHours, ShiftKind, ShiftStatus } from "@hrms/shared";

export type ShiftVersion = {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  startTime: string;
  endTime: string;
  crossesMidnight: boolean;
  scheduledBreakMinutes: number;
  breakPaid: boolean;
  requiredMinutes: number | null;
  coreStart: string | null;
  coreEnd: string | null;
  graceInMinutes: number | null;
  graceOutMinutes: number | null;
  /** Null inherits the company attendance rules; 0 is a value. */
  earlyClockInMinutes?: number | null;
  autoClockOutMinutes?: number | null;
  halfDayMinutes: number | null;
  fullDayMinutes: number | null;
  changeReason: string | null;
  hours: ShiftHours;
};

export type ShiftItem = {
  id: string;
  code: string;
  name: string;
  kind: ShiftKind;
  status: ShiftStatus;
  current: ShiftVersion | null;
  upcoming: ShiftVersion | null;
  versionCount: number;
  usage: { assignments: number; defaults: number; rosterOverrides: number };
};

export type ShiftDetail = { shift: ShiftItem; versions: ShiftVersion[] };

export type RotationStep = { position: number; shiftId: string | null; shiftCode: string | null; shiftName: string | null; days: number };
export type RotationItem = { id: string; name: string; anchorDate: string; status: "draft" | "published"; cycleDays: number; steps: RotationStep[]; assignments: number };

export type DefaultItem = {
  id: string;
  branchId: string | null;
  branchName: string | null;
  shiftId: string;
  shiftCode: string;
  shiftName: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  current: boolean;
};

export type BranchZone = { id: string; name: string; code: string | null; legalEntityName: string; timezone: string | null; timezoneFrom: string | null; today: string | null };

export type ShiftRef = { id: string; code: string; name: string };

export type RosterDay = {
  date: string;
  status: "scheduled" | "off" | "missing";
  missingReason: "no_schedule" | "no_version" | null;
  source: "override" | "assignment" | "default" | null;
  shift: ShiftRef | null;
  startAt: string | null;
  endAt: string | null;
  overrideId: string | null;
  holiday: { kind: "holiday" | "optional_picked" | "none"; name: string | null } | null;
};

export type RosterRow = {
  employee: { id: string; code: string; name: string; departmentName: string | null; branchName: string | null };
  canAssign: boolean;
  days: RosterDay[];
};

export type RosterPage = {
  view: "week" | "month";
  from: string;
  to: string;
  today: string;
  weeklyOff: "not_configured";
  page: number;
  pageSize: number;
  total: number;
  rows: RosterRow[];
};

export type BulkPreview = {
  effectiveFrom: string;
  effectiveTo: string | null;
  total: number;
  counts: Record<"ready" | "warning" | "conflict" | "error", number>;
  canConfirm: boolean;
  fingerprint: string;
  rows: { rowNumber: number | null; employeeCode: string | null; employeeName: string | null; currentLabel: string; proposedLabel: string | null; status: "ready" | "warning" | "conflict" | "error"; messages: string[] }[];
};

/** "09:00–18:00" (with "+1" for an overnight end), or the window of a flexible shift. */
export const timingLabel = (version: Pick<ShiftVersion, "startTime" | "endTime" | "crossesMidnight"> | null): string =>
  version ? `${version.startTime}–${version.endTime}${version.crossesMidnight ? " (+1)" : ""}` : "No version in force";

/** "Mon 7 Dec" — a calendar date as the roster shows it. Dates are plain dates: read as UTC so no zone shifts them. */
export const dayLabel = (iso: string, options: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" }): string =>
  new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

/** The wall-clock window of a shift version, as the roster and the assignments view show it. */
export type TimingWindow = { startTime: string; endTime: string; crossesMidnight: boolean };

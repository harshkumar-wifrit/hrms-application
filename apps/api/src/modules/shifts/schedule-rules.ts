// The schedule rules of spec 49 (§10, §16): what one employee works on one date, from the rows already loaded. Pure: the
// loader (schedule-loader.ts) reads the database and hands these rows in; this file decides. Priority, first match wins:
//   1. a one-day roster override (`RosterOverride`), 2. the employee's shift or rotation assignment, 3. the branch default,
//   4. the company default. Nothing matches → status `missing` (never a hardcoded shift). A rotation step or an override
//   with no shift is `off`.
import { rotationStepOn, shiftHours, toMinutes, type ShiftHours, type ShiftKind } from "@hrms/shared";
import { addIsoDays, zonedInstant, zoneOnDate, type ZonePeriod } from "./zoned-time.js";

export type ShiftRow = { id: string; code: string; name: string; kind: ShiftKind; status: "active" | "inactive" };

export type VersionRow = {
  id: string;
  shiftId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  startTime: string;
  endTime: string;
  crossesMidnight: boolean;
  scheduledBreakMinutes: number;
  breakPaid: boolean;
  breakStart: string | null;
  breakEnd: string | null;
  requiredMinutes: number | null;
  coreStart: string | null;
  coreEnd: string | null;
  graceInMinutes: number | null;
  graceOutMinutes: number | null;
  halfDayMinutes: number | null;
  fullDayMinutes: number | null;
  /** Shift overrides of the attendance timing; null (or absent) inherits the attendance rules policy. */
  earlyClockInMinutes?: number | null;
  autoClockOutMinutes?: number | null;
};

export type AssignmentRow = {
  id: string;
  employeeId: string;
  shiftId: string | null;
  rotationPatternId: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
};

export type PatternRow = {
  id: string;
  name: string;
  anchorDate: string;
  steps: { position: number; shiftId: string | null; days: number }[];
};

export type OverrideRow = { id: string; employeeId: string; date: string; shiftId: string | null; isOff: boolean };

export type DefaultRow = { branchId: string | null; shiftId: string; effectiveFrom: string; effectiveTo: string | null };

export type BranchZoneRow = { id: string; timezone: string | null; timezoneFrom: string | null; history: ZonePeriod[] };

/** Everything the rules need, loaded once for a set of employees and dates. */
export type ScheduleContext = {
  tenantTimezone: string;
  shifts: Map<string, ShiftRow>;
  versionsByShift: Map<string, VersionRow[]>;
  assignmentsByEmployee: Map<string, AssignmentRow[]>;
  patterns: Map<string, PatternRow>;
  /** Keyed `employeeId|date`. */
  overrides: Map<string, OverrideRow>;
  defaults: DefaultRow[];
  branches: Map<string, BranchZoneRow>;
  /** The employee's branch on a date (from the employment history), null when none or unknown. */
  branchOn: (employeeId: string, date: string) => string | null;
};

export type ScheduleSource = "override" | "assignment" | "default";

export type ScheduleResult = {
  employeeId: string;
  /** The attendance date: the local date in the applicable zone. An overnight shift belongs to its start date. */
  date: string;
  status: "scheduled" | "off" | "missing";
  /** Why nothing is scheduled: `no_schedule` (no assignment or default), `no_version` (the shift has no version for the date). */
  missingReason: "no_schedule" | "no_version" | null;
  source: ScheduleSource | null;
  overrideId: string | null;
  assignmentId: string | null;
  rotation: { patternId: string; patternName: string; position: number; dayInCycle: number; cycleDays: number } | null;
  shift: { id: string; code: string; name: string; kind: ShiftKind; status: "active" | "inactive" } | null;
  shiftVersionId: string | null;
  zone: string;
  zoneSource: "branch" | "tenant";
  /** The clock times as entered (the window for a flexible shift). */
  timing: { startTime: string; endTime: string; crossesMidnight: boolean } | null;
  startAt: string | null;
  endAt: string | null;
  /** Flexible shifts: the window, the hours to work inside it, and the core block if one is set. No lateness rule without a core start. */
  flexible: { windowStartAt: string; windowEndAt: string; requiredMinutes: number; coreStartAt: string | null; coreEndAt: string | null } | null;
  hours: ShiftHours | null;
  breakPaid: boolean;
  /** Attendance thresholds the shift sets. A null value inherits the attendance rules policy (spec 50, not built yet). */
  thresholds: {
    graceInMinutes: number | null;
    graceOutMinutes: number | null;
    halfDayMinutes: number | null;
    fullDayMinutes: number | null;
    inheritedFields: ("graceInMinutes" | "graceOutMinutes" | "halfDayMinutes" | "fullDayMinutes")[];
  };
  /** The shift's own Early Clock In / Automatic Clock Out durations. Null inherits the attendance rules policy; 0 is a value. */
  punchWindow: { earlyClockInMinutes: number | null; autoClockOutMinutes: number | null };
};

const covers = (from: string, to: string | null, date: string): boolean => from <= date && (to === null || date <= to);

export const versionOn = (versions: readonly VersionRow[] | undefined, date: string): VersionRow | null =>
  versions?.find((version) => covers(version.effectiveFrom, version.effectiveTo, date)) ?? null;

const isoOf = (instant: Date | null): string | null => (instant ? instant.toISOString() : null);

/** The instant a clock time falls on, counted from the shift's start date: an overnight end is on the next day. */
const timeAt = (date: string, time: string, startTime: string, zone: string): Date => {
  // A core or window time earlier on the clock than the shift start belongs to the next day (after midnight).
  const day = toMinutes(time) < toMinutes(startTime) ? addIsoDays(date, 1) : date;
  return zonedInstant(day, time, zone);
};

const buildResult = (
  base: Pick<ScheduleResult, "employeeId" | "date" | "zone" | "zoneSource">,
  partial: Partial<ScheduleResult> & Pick<ScheduleResult, "status">,
): ScheduleResult => ({
  missingReason: null,
  source: null,
  overrideId: null,
  assignmentId: null,
  rotation: null,
  shift: null,
  shiftVersionId: null,
  timing: null,
  startAt: null,
  endAt: null,
  flexible: null,
  hours: null,
  breakPaid: false,
  thresholds: { graceInMinutes: null, graceOutMinutes: null, halfDayMinutes: null, fullDayMinutes: null, inheritedFields: [] },
  punchWindow: { earlyClockInMinutes: null, autoClockOutMinutes: null },
  ...base,
  ...partial,
});

/** Fills the shift part of a result: the version in force, the instants in the zone, the thresholds and the hours. */
const withShift = (
  base: Pick<ScheduleResult, "employeeId" | "date" | "zone" | "zoneSource">,
  shift: ShiftRow,
  version: VersionRow | null,
  extra: Partial<ScheduleResult>,
): ScheduleResult => {
  if (!version) {
    return buildResult(base, { ...extra, status: "missing", missingReason: "no_version", shift: toShiftSummary(shift) });
  }
  const { date, zone } = base;
  const startAt = zonedInstant(date, version.startTime, zone);
  const endAt = timeAt(date, version.endTime, version.startTime, zone);
  const flexible: ScheduleResult["flexible"] =
    shift.kind === "flexible" && version.requiredMinutes !== null
      ? {
          windowStartAt: startAt.toISOString(),
          windowEndAt: endAt.toISOString(),
          requiredMinutes: version.requiredMinutes,
          coreStartAt: version.coreStart ? isoOf(timeAt(date, version.coreStart, version.startTime, zone)) : null,
          coreEndAt: version.coreEnd ? isoOf(timeAt(date, version.coreEnd, version.startTime, zone)) : null,
        }
      : null;
  const inherited: ScheduleResult["thresholds"]["inheritedFields"] = [];
  const threshold = (value: number | null, field: (typeof inherited)[number]): number | null => {
    if (value === null) inherited.push(field);
    return value;
  };
  return buildResult(base, {
    ...extra,
    status: "scheduled",
    shift: toShiftSummary(shift),
    shiftVersionId: version.id,
    timing: { startTime: version.startTime, endTime: version.endTime, crossesMidnight: version.crossesMidnight },
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    flexible,
    hours: shiftHours(
      {
        startTime: version.startTime,
        endTime: version.endTime,
        scheduledBreakMinutes: version.scheduledBreakMinutes,
        breakPaid: version.breakPaid,
        requiredMinutes: version.requiredMinutes,
      },
      shift.kind,
    ),
    breakPaid: version.breakPaid,
    thresholds: {
      graceInMinutes: threshold(version.graceInMinutes, "graceInMinutes"),
      graceOutMinutes: threshold(version.graceOutMinutes, "graceOutMinutes"),
      halfDayMinutes: threshold(version.halfDayMinutes, "halfDayMinutes"),
      fullDayMinutes: threshold(version.fullDayMinutes, "fullDayMinutes"),
      inheritedFields: inherited,
    },
    punchWindow: { earlyClockInMinutes: version.earlyClockInMinutes ?? null, autoClockOutMinutes: version.autoClockOutMinutes ?? null },
  });
};

const toShiftSummary = (shift: ShiftRow): NonNullable<ScheduleResult["shift"]> => ({
  id: shift.id,
  code: shift.code,
  name: shift.name,
  kind: shift.kind,
  status: shift.status,
});

/** The zone and the zone's source for an employee on a date. */
const zoneFor = (ctx: ScheduleContext, employeeId: string, date: string): { zone: string; zoneSource: "branch" | "tenant" } => {
  const branchId = ctx.branchOn(employeeId, date);
  const branch = branchId ? ctx.branches.get(branchId) : undefined;
  const zone = branch ? zoneOnDate(date, branch) : null;
  return zone ? { zone, zoneSource: "branch" } : { zone: ctx.tenantTimezone, zoneSource: "tenant" };
};

/** The assignment in force for an employee on a date (assignments never overlap, so there is at most one). */
export const assignmentOn = (ctx: ScheduleContext, employeeId: string, date: string): AssignmentRow | null =>
  (ctx.assignmentsByEmployee.get(employeeId) ?? []).find((row) => covers(row.effectiveFrom, row.effectiveTo, date)) ?? null;

/** The default in force for an employee on a date: their branch's default, else the company default. */
export const defaultOn = (ctx: ScheduleContext, employeeId: string, date: string): DefaultRow | null => {
  const branchId = ctx.branchOn(employeeId, date);
  const defaultFor = (scopeBranch: string | null): DefaultRow | undefined =>
    ctx.defaults.find((row) => row.branchId === scopeBranch && covers(row.effectiveFrom, row.effectiveTo, date));
  return (branchId ? defaultFor(branchId) : undefined) ?? defaultFor(null) ?? null;
};

/** What one employee is scheduled to work on `date` (`YYYY-MM-DD`, the attendance date in the applicable zone). */
export const resolveSchedule = (ctx: ScheduleContext, employeeId: string, date: string): ScheduleResult => {
  const { zone, zoneSource } = zoneFor(ctx, employeeId, date);
  const base = { employeeId, date, zone, zoneSource };

  // 1. A one-day roster override.
  const override = ctx.overrides.get(`${employeeId}|${date}`);
  if (override) {
    if (override.isOff || !override.shiftId) {
      return buildResult(base, { status: "off", source: "override", overrideId: override.id });
    }
    const shift = ctx.shifts.get(override.shiftId);
    if (shift) {
      return withShift(base, shift, versionOn(ctx.versionsByShift.get(shift.id), date), { source: "override", overrideId: override.id });
    }
  }

  // 2. The employee's assignment in force on the date (a shift, or a rotation pattern that yields a shift or an off day).
  const assignment = assignmentOn(ctx, employeeId, date);
  if (assignment) {
    if (assignment.rotationPatternId) {
      const pattern = ctx.patterns.get(assignment.rotationPatternId);
      const step = pattern ? rotationStepOn(pattern.steps, pattern.anchorDate, date) : null;
      if (pattern && step) {
        const rotation = { patternId: pattern.id, patternName: pattern.name, position: step.position, dayInCycle: step.dayInCycle, cycleDays: step.cycleDays };
        if (!step.shiftId) return buildResult(base, { status: "off", source: "assignment", assignmentId: assignment.id, rotation });
        const shift = ctx.shifts.get(step.shiftId);
        if (shift) {
          return withShift(base, shift, versionOn(ctx.versionsByShift.get(shift.id), date), { source: "assignment", assignmentId: assignment.id, rotation });
        }
      }
    } else if (assignment.shiftId) {
      const shift = ctx.shifts.get(assignment.shiftId);
      if (shift) {
        return withShift(base, shift, versionOn(ctx.versionsByShift.get(shift.id), date), { source: "assignment", assignmentId: assignment.id });
      }
    }
  }

  // 3–4. The branch default, else the company default.
  const chosen = defaultOn(ctx, employeeId, date);
  if (chosen) {
    const shift = ctx.shifts.get(chosen.shiftId);
    if (shift) return withShift(base, shift, versionOn(ctx.versionsByShift.get(shift.id), date), { source: "default" });
  }

  return buildResult(base, { status: "missing", missingReason: "no_schedule" });
};

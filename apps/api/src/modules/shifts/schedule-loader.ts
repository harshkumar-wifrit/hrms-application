// The central schedule service's reader (spec 49 §16): `scheduleFor(employeeId, date)` and its range twin. It loads, in a
// fixed number of queries for the whole set of employees and dates, everything the rules in schedule-rules.ts need, then
// asks them. Other attendance modules (53, 54, 60…) call THIS — none of them reads the roster tables directly.
import type { Prisma } from "../../generated/prisma/client.js";
import { type EmployeeStatus } from "@hrms/shared";
import { dateOfIso, isoDateOf } from "../../lib/dates.js";
import { getTenantContext, tenantPrisma, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { holidayFor, holidaysBetween, type HolidayAnswer } from "../holidays/index.js";
import { parseChanges, projectionAsOf, type Projection, type TimelineEvent } from "../core-hr/employment-timeline.js";
import { resolveSchedule, type AssignmentRow, type BranchZoneRow, type DefaultRow, type OverrideRow, type PatternRow, type ScheduleContext, type ScheduleResult, type ShiftRow, type VersionRow } from "./schedule-rules.js";
import { parseZoneHistory } from "./zoned-time.js";
import { weeklyOffForSchedule } from "../attendance/attendance-policy.js";

export type ScheduleDb = Pick<
  TenantTransactionClient,
  | "tenant" | "employee" | "employmentEvent" | "branch" | "shiftAssignment" | "rotationPattern" | "rosterOverride" | "shiftDefault" | "shift" | "shiftVersion"
  | "employeeGroupMembership" | "employeeGroup" | "legalEntity" | "policyVersion"
>;

/** A schedule answer as other modules receive it: the rules' result plus the holiday that applies (spec 48). */
export type ScheduleAnswer = ScheduleResult & {
  holiday: HolidayAnswer | null;
  /** null means the employee has no published attendance rules policy for the attendance date. */
  isWeeklyOff: boolean | null;
  weeklyOffSource: "policy" | "roster" | "not_configured";
  weeklyOffPolicyVersion: number | null;
};

const iso = (value: Date | null): string | null => (value ? isoDateOf(value) : null);

/** Everything the schedule rules read, for these employees and attendance dates. Fixed number of queries. */
export const loadScheduleContext = async (
  db: ScheduleDb,
  tenantId: string,
  employeeIds: readonly string[],
  from: string,
  to: string,
): Promise<ScheduleContext> => {
  const fromDay = dateOfIso(from);
  const toDay = dateOfIso(to);
  const coversRange = {
    effectiveFrom: { lte: toDay },
    OR: [{ effectiveTo: null }, { effectiveTo: { gte: fromDay } }],
  } satisfies Prisma.ShiftAssignmentWhereInput;

  const [tenant, employees, events, branches, assignments, overrides, defaults, shifts, versions] = await Promise.all([
    db.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } }),
    db.employee.findMany({
      where: { id: { in: [...employeeIds] } },
      select: { id: true, legalEntityId: true, branchId: true, departmentId: true, designationId: true, managerId: true, status: true },
    }),
    db.employmentEvent.findMany({
      where: { employeeId: { in: [...employeeIds] } },
      select: { id: true, employeeId: true, type: true, effectiveDate: true, changes: true, createdAt: true },
    }),
    db.branch.findMany({ select: { id: true, timezone: true, timezoneFrom: true, timezoneHistory: true } }),
    db.shiftAssignment.findMany({
      where: { employeeId: { in: [...employeeIds] }, ...coversRange },
      select: { id: true, employeeId: true, shiftId: true, rotationPatternId: true, effectiveFrom: true, effectiveTo: true },
    }),
    db.rosterOverride.findMany({
      where: { employeeId: { in: [...employeeIds] }, date: { gte: fromDay, lte: toDay } },
      select: { id: true, employeeId: true, date: true, shiftId: true, isOff: true },
    }),
    db.shiftDefault.findMany({
      where: {
        effectiveFrom: { lte: toDay },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: fromDay } }],
      },
      select: { branchId: true, shiftId: true, effectiveFrom: true, effectiveTo: true },
    }),
    db.shift.findMany({ select: { id: true, code: true, name: true, kind: true, status: true } }),
    db.shiftVersion.findMany({
      where: { effectiveFrom: { lte: toDay }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: fromDay } }] },
    }),
  ]);

  const patternIds = [...new Set(assignments.map((row) => row.rotationPatternId).filter((id): id is string => id !== null))];
  const patternRows = patternIds.length
    ? await db.rotationPattern.findMany({ where: { id: { in: patternIds } }, select: { id: true, name: true, anchorDate: true, steps: { select: { position: true, shiftId: true, days: true } } } })
    : [];

  // The employment history decides which branch an employee was in on a date (spec 35), so a past schedule keeps its branch.
  const timelines = new Map<string, TimelineEvent[]>();
  for (const event of events) {
    const list = timelines.get(event.employeeId) ?? [];
    list.push({ id: event.id, type: event.type, effectiveDate: isoDateOf(event.effectiveDate), createdAt: event.createdAt, changes: parseChanges(event.changes) });
    timelines.set(event.employeeId, list);
  }
  const records = new Map(
    employees.map((employee) => [
      employee.id,
      {
        record: {
          legalEntityId: employee.legalEntityId,
          branchId: employee.branchId,
          departmentId: employee.departmentId,
          designationId: employee.designationId,
          managerId: employee.managerId,
          status: employee.status as EmployeeStatus,
        } satisfies Projection,
      },
    ]),
  );

  const shiftMap = new Map<string, ShiftRow>(shifts.map((row) => [row.id, { id: row.id, code: row.code, name: row.name, kind: row.kind, status: row.status }]));
  const versionsByShift = new Map<string, VersionRow[]>();
  for (const row of versions) {
    const shiftId = row.shiftId;
    const mapped: VersionRow = {
      id: row.id,
      shiftId,
      effectiveFrom: isoDateOf(row.effectiveFrom),
      effectiveTo: iso(row.effectiveTo),
      startTime: row.startTime,
      endTime: row.endTime,
      crossesMidnight: row.crossesMidnight,
      scheduledBreakMinutes: row.scheduledBreakMinutes,
      breakPaid: row.breakPaid,
      breakStart: row.breakStart,
      breakEnd: row.breakEnd,
      requiredMinutes: row.requiredMinutes,
      coreStart: row.coreStart,
      coreEnd: row.coreEnd,
      graceInMinutes: row.graceInMinutes,
      graceOutMinutes: row.graceOutMinutes,
      halfDayMinutes: row.halfDayMinutes,
      fullDayMinutes: row.fullDayMinutes,
      earlyClockInMinutes: row.earlyClockInMinutes,
      autoClockOutMinutes: row.autoClockOutMinutes,
    };
    versionsByShift.set(shiftId, [...(versionsByShift.get(shiftId) ?? []), mapped]);
  }

  const assignmentsByEmployee = new Map<string, AssignmentRow[]>();
  for (const row of assignments) {
    const list = assignmentsByEmployee.get(row.employeeId) ?? [];
    list.push({
      id: row.id,
      employeeId: row.employeeId,
      shiftId: row.shiftId,
      rotationPatternId: row.rotationPatternId,
      effectiveFrom: isoDateOf(row.effectiveFrom),
      effectiveTo: iso(row.effectiveTo),
    });
    assignmentsByEmployee.set(row.employeeId, list);
  }

  const patterns = new Map<string, PatternRow>(
    patternRows.map((row) => [
      row.id,
      { id: row.id, name: row.name, anchorDate: isoDateOf(row.anchorDate), steps: row.steps.map((step) => ({ position: step.position, shiftId: step.shiftId, days: step.days })) },
    ]),
  );

  const overrideMap = new Map<string, OverrideRow>();
  for (const row of overrides) {
    const date = isoDateOf(row.date);
    overrideMap.set(`${row.employeeId}|${date}`, { id: row.id, employeeId: row.employeeId, date, shiftId: row.shiftId, isOff: row.isOff });
  }

  const defaultRows: DefaultRow[] = defaults.map((row) => ({
    branchId: row.branchId,
    shiftId: row.shiftId,
    effectiveFrom: isoDateOf(row.effectiveFrom),
    effectiveTo: iso(row.effectiveTo),
  }));

  const branchMap = new Map<string, BranchZoneRow>(
    branches.map((row) => [
      row.id,
      { id: row.id, timezone: row.timezone, timezoneFrom: iso(row.timezoneFrom), history: parseZoneHistory(row.timezoneHistory) },
    ]),
  );

  return {
    tenantTimezone: tenant?.timezone ?? "UTC",
    shifts: shiftMap,
    versionsByShift,
    assignmentsByEmployee,
    patterns,
    overrides: overrideMap,
    defaults: defaultRows,
    branches: branchMap,
    branchOn: (employeeId, date) => {
      const entry = records.get(employeeId);
      if (!entry) return null;
      return projectionAsOf(timelines.get(employeeId) ?? [], date, entry.record).branchId;
    },
  };
};

const tenantIdOf = (): string => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("The schedule service runs inside a tenant's context");
  return tenantId;
};

/**
 * Resolves the schedules of several employees over a range of attendance dates, without holidays. The roster screen and
 * the attendance processing call this; `scheduleFor` is the one-employee, one-day form.
 */
export const scheduleForRange = async (
  employeeIds: readonly string[],
  from: string,
  to: string,
  db: ScheduleDb = tenantPrisma,
): Promise<Map<string, ScheduleResult[]>> => {
  const tenantId = tenantIdOf();
  const ctx = await loadScheduleContext(db, tenantId, employeeIds, from, to);
  const days: string[] = [];
  for (let day = from; day <= to; day = addDay(day)) days.push(day);
  const result = new Map<string, ScheduleResult[]>();
  for (const employeeId of employeeIds) {
    result.set(employeeId, days.map((day) => resolveSchedule(ctx, employeeId, day)));
  }
  return result;
};

const addDay = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * What `employeeId` is scheduled to work on `date` (spec 49 §16). Expected by attendance (53), leave (60) and the roster.
 * The `holiday` is the answer of the holidays module for the same date (`calendarId: null` = not configured).
 */
export const scheduleFor = async (employeeId: string, date: string, db: ScheduleDb = tenantPrisma): Promise<ScheduleAnswer> => {
  const result = (await scheduleForRange([employeeId], date, date, db)).get(employeeId)?.[0];
  if (!result) throw new Error("scheduleFor: no result");
  const [holiday, weeklyOff] = await Promise.all([
    holidayFor(employeeId, date, db as unknown as Parameters<typeof holidayFor>[2]),
    weeklyOffForSchedule(employeeId, result, db),
  ]);
  return {
    ...result,
    holiday,
    isWeeklyOff: weeklyOff.isWeeklyOff,
    weeklyOffSource: weeklyOff.source,
    weeklyOffPolicyVersion: weeklyOff.version,
  };
};

/** Holidays for an employee over a range, one answer per date (a fixed number of queries). */
export const holidaysForRange = (employeeId: string, from: string, to: string, db: ScheduleDb = tenantPrisma): Promise<HolidayAnswer[]> =>
  holidaysBetween(employeeId, from, to, db as unknown as Parameters<typeof holidaysBetween>[3]);

// The employee's own shift and roster (spec 49, ESS). Read-only and self-only: the employee is always the session's own
// (`access.employeeId`), never an id from the request. It answers with the same central service as everything else:
// `resolveSchedule` for each day, `assignmentOn` / `defaultOn` for the arrangement in force, `holidaysForRange` for the
// holidays, and `rosterRange` for the week or month shown. Names and clock times only: no shift codes, ids or policy versions.
import { shiftHours, type MyRoster, type MyRosterArrangement, type MyRosterDay, type MyRosterTiming, type MyRosterUpcoming, type ShiftKind } from "@hrms/shared";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { holidaysForRange, loadScheduleContext } from "./schedule-loader.js";
import { assignmentOn, defaultOn, resolveSchedule, versionOn, type ScheduleContext, type VersionRow } from "./schedule-rules.js";
import { rosterRange, type RosterView } from "./roster-read.js";
import { tenantToday } from "./common.js";
import { addIsoDays } from "./zoned-time.js";

/** How far ahead an upcoming arrangement is looked for. */
const UPCOMING_HORIZON_DAYS = 366;

const timingOf = (version: VersionRow | null): MyRosterTiming | null =>
  version ? { startTime: version.startTime, endTime: version.endTime, crossesMidnight: version.crossesMidnight } : null;

const daysBetween = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let day = from; day <= to; day = addIsoDays(day, 1)) out.push(day);
  return out;
};

/** The arrangement in force today: the employee's assignment, else the default for their branch. Null = nothing assigned. */
const currentArrangement = (ctx: ScheduleContext, employeeId: string, today: string): MyRosterArrangement | null => {
  const todayResult = resolveSchedule(ctx, employeeId, today);
  const assignment = assignmentOn(ctx, employeeId, today);
  const chosenDefault = assignment ? null : defaultOn(ctx, employeeId, today);
  if (!assignment && !chosenDefault) return null;

  const source = assignment ? "assignment" : "default";
  const span = assignment ? { from: assignment.effectiveFrom, to: assignment.effectiveTo } : { from: chosenDefault!.effectiveFrom, to: chosenDefault!.effectiveTo };
  const effectiveFrom = span.from;
  const effectiveTo = span.to;

  if (assignment?.rotationPatternId) {
    // A rotation: its name, and today's step. The clock times and hours are today's shift, when today is a working day.
    const rotation = todayResult.rotation;
    const version = todayResult.shift ? versionOn(ctx.versionsByShift.get(todayResult.shift.id), today) : null;
    return {
      source,
      kind: "rotation",
      name: rotation?.patternName ?? ctx.patterns.get(assignment.rotationPatternId)?.name ?? "Rotation",
      rotation: rotation ? { name: rotation.patternName, cycleDays: rotation.cycleDays, todayStatus: todayResult.status } : null,
      timing: timingOf(version),
      workingMinutes: version && todayResult.shift ? shiftHours(version, todayResult.shift.kind).netWorkingMinutes : null,
      breakMinutes: version && todayResult.shift ? shiftHours(version, todayResult.shift.kind).breakMinutes : null,
      effectiveFrom,
      effectiveTo,
    };
  }

  // A fixed or flexible shift: the shift as assignment or default gives it, with the version in force today.
  const shiftId = assignment?.shiftId ?? chosenDefault?.shiftId ?? null;
  const shift = shiftId ? ctx.shifts.get(shiftId) : undefined;
  if (!shift) return null;
  const version = versionOn(ctx.versionsByShift.get(shift.id), today);
  const hours = version ? shiftHours(version, shift.kind) : null;
  return {
    source,
    kind: shift.kind,
    name: shift.name,
    rotation: null,
    timing: timingOf(version),
    workingMinutes: hours?.netWorkingMinutes ?? null,
    breakMinutes: hours?.breakMinutes ?? null,
    effectiveFrom,
    effectiveTo,
  };
};

/**
 * The next change to the employee's arrangement after today, if one is already set. An assignment starting later wins; a
 * default starting later counts only where no assignment covers its first day and it applies to the branch then.
 */
const upcomingChange = (ctx: ScheduleContext, employeeId: string, today: string): MyRosterUpcoming | null => {
  type Candidate = { effectiveFrom: string; kind: "fixed" | "flexible" | "rotation"; name: string; timing: MyRosterTiming | null };
  const candidates: Candidate[] = [];

  for (const row of ctx.assignmentsByEmployee.get(employeeId) ?? []) {
    if (row.effectiveFrom <= today) continue;
    if (row.rotationPatternId) {
      const pattern = ctx.patterns.get(row.rotationPatternId);
      candidates.push({ effectiveFrom: row.effectiveFrom, kind: "rotation", name: pattern?.name ?? "Rotation", timing: null });
    } else if (row.shiftId) {
      const shift = ctx.shifts.get(row.shiftId);
      if (shift) {
        const version = versionOn(ctx.versionsByShift.get(shift.id), row.effectiveFrom);
        candidates.push({ effectiveFrom: row.effectiveFrom, kind: shift.kind, name: shift.name, timing: timingOf(version) });
      }
    }
  }

  for (const row of ctx.defaults) {
    if (row.effectiveFrom <= today) continue;
    if (row.branchId !== null && row.branchId !== ctx.branchOn(employeeId, row.effectiveFrom)) continue;
    if (assignmentOn(ctx, employeeId, row.effectiveFrom)) continue;
    const shift = ctx.shifts.get(row.shiftId);
    if (!shift) continue;
    const version = versionOn(ctx.versionsByShift.get(shift.id), row.effectiveFrom);
    candidates.push({ effectiveFrom: row.effectiveFrom, kind: shift.kind, name: shift.name, timing: timingOf(version) });
  }

  candidates.sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : 0));
  return candidates[0] ?? null;
};

export type MyRosterQuery = { view: RosterView; date: string | null };

export const getMyRoster = async (tenantId: string, employeeId: string, query: MyRosterQuery): Promise<MyRoster> => {
  const today = await tenantToday(tenantPrisma, tenantId);
  const anchor = query.date ?? today;
  const { from, to } = rosterRange(query.view, anchor);
  // One context for the shown dates and the look-ahead, so the arrangement and the upcoming change come from the same data.
  const ctx = await loadScheduleContext(
    tenantPrisma,
    tenantId,
    [employeeId],
    from < today ? from : today,
    to > addIsoDays(today, UPCOMING_HORIZON_DAYS) ? to : addIsoDays(today, UPCOMING_HORIZON_DAYS),
  );

  const holidays = await holidaysForRange(employeeId, from, to, tenantPrisma);
  const holidayByDate = new Map(holidays.map((holiday) => [holiday.date, holiday]));

  const days: MyRosterDay[] = daysBetween(from, to).map((date) => {
    const result = resolveSchedule(ctx, employeeId, date);
    const holiday = holidayByDate.get(date);
    return {
      date,
      status: result.status,
      shift: result.shift ? { name: result.shift.name, kind: result.shift.kind as ShiftKind } : null,
      timing: result.timing ? { ...result.timing } : null,
      rotationName: result.rotation?.patternName ?? null,
      adjusted: result.source === "override",
      holiday: holiday && holiday.kind !== "none" ? { kind: holiday.kind, name: holiday.name ?? "" } : null,
    };
  });

  return {
    today,
    view: query.view,
    from,
    to,
    current: currentArrangement(ctx, employeeId, today),
    upcoming: upcomingChange(ctx, employeeId, today),
    days,
  };
};

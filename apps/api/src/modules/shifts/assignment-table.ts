// The Assignments view of the roster (spec 49, roster redesign): one row per employee in the caller's `attendance:read`
// scope. It shows the explicit assignment that matters now or next (active, else upcoming, else the latest ended one), the
// status derived from its dates, and the shift the employee works: the assignment's while it is active or upcoming, else the
// default that applies today (`scheduleForRange`, source "default"). Read-only: every change goes through the assignment
// routes. Nothing is stored here: ShiftAssignment, ShiftVersion and the schedule answer are the only inputs.
import { protectedEmployeesBeyondAuthority } from "../../lib/access/target-protection.js";
import { AppError } from "../../lib/errors.js";
import { resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { isoOf, tenantToday, type ShiftContext } from "./common.js";
import { employeeWhere } from "./roster-read.js";
import { scheduleForRange } from "./schedule-loader.js";

export type AssignmentStatus = "active" | "upcoming" | "ended" | "unassigned";
export const ASSIGNMENT_STATUSES: readonly AssignmentStatus[] = ["active", "upcoming", "ended", "unassigned"];

/** Filtering by status or shift needs every matching employee's assignments; a narrower filter is asked for above this. */
const FILTER_LIMIT = 1000;

export type TimingWindow = { startTime: string; endTime: string; crossesMidnight: boolean };

export type ShownShift = {
  kind: "shift" | "rotation" | "default";
  id: string | null;
  code: string | null;
  name: string;
  timing: TimingWindow | null;
};

export type AssignmentTableRow = {
  employee: { id: string; code: string; name: string; departmentName: string | null; branchName: string | null };
  canAssign: boolean;
  status: AssignmentStatus;
  assignment: {
    id: string;
    shift: { id: string; code: string; name: string } | null;
    rotation: { id: string; name: string } | null;
    effectiveFrom: string;
    effectiveTo: string | null;
  } | null;
  shown: ShownShift | null;
};

export type AssignmentTablePage = {
  today: string;
  page: number;
  pageSize: number;
  total: number;
  rows: AssignmentTableRow[];
};

export type AssignmentTableQuery = {
  q?: string;
  departmentId?: string;
  branchId?: string;
  shiftId?: string;
  status?: AssignmentStatus;
  page: number;
  pageSize: number;
};

type Dates = { effectiveFrom: string; effectiveTo: string | null };

/** Active: started and not yet ended (an open end counts as not ended). Upcoming: starts after today. Ended: finished before today. */
export const assignmentStatus = (row: Dates, today: string): Exclude<AssignmentStatus, "unassigned"> => {
  if (row.effectiveFrom > today) return "upcoming";
  return row.effectiveTo === null || row.effectiveTo >= today ? "active" : "ended";
};

/**
 * The one assignment to show: an active one (the latest started), else the soonest upcoming, else the latest ended. The
 * database refuses overlaps, so the active one is normally the only one.
 */
export const pickAssignment = <T extends Dates>(rows: readonly T[], today: string): { row: T; status: Exclude<AssignmentStatus, "unassigned"> } | null => {
  const tagged = rows.map((row) => ({ row, status: assignmentStatus(row, today) }));
  const first = (status: Exclude<AssignmentStatus, "unassigned">, direction: 1 | -1) =>
    tagged
      .filter((item) => item.status === status)
      .sort((a, b) => direction * (a.row.effectiveFrom < b.row.effectiveFrom ? -1 : a.row.effectiveFrom > b.row.effectiveFrom ? 1 : 0))[0];
  return first("active", -1) ?? first("upcoming", 1) ?? first("ended", -1) ?? null;
};

export type VersionWindow = TimingWindow & { shiftId: string; effectiveFrom: string; effectiveTo: string | null };

/** The timing of a shift on a date: the version in force that day, if any. */
export const timingOn = (versions: readonly VersionWindow[], shiftId: string, date: string): TimingWindow | null => {
  const version = versions.find((item) => item.shiftId === shiftId && item.effectiveFrom <= date && (item.effectiveTo === null || item.effectiveTo >= date));
  return version ? { startTime: version.startTime, endTime: version.endTime, crossesMidnight: version.crossesMidnight } : null;
};

/**
 * The shift shown for one employee. The assignment's while it is active or upcoming; otherwise the default applying today;
 * otherwise the assignment that has ended (so its name is still visible). Timing is read on the date the status is about:
 * today for active, the start for upcoming, the last day for ended.
 */
export const shownShift = (
  picked: { row: { shiftId: string | null; rotationPatternId: string | null; effectiveFrom: string; effectiveTo: string | null; shift: { id: string; code: string; name: string } | null; rotation: { id: string; name: string } | null }; status: Exclude<AssignmentStatus, "unassigned"> } | null,
  defaultShift: { id: string; code: string; name: string } | null,
  versions: readonly VersionWindow[],
  today: string,
): ShownShift | null => {
  if (picked && (picked.status === "active" || picked.status === "upcoming")) return assignmentShown(picked, versions, today);
  if (defaultShift) return { kind: "default", id: defaultShift.id, code: defaultShift.code, name: defaultShift.name, timing: timingOn(versions, defaultShift.id, today) };
  return picked ? assignmentShown(picked, versions, today) : null;
};

const assignmentShown = (
  picked: { row: { shiftId: string | null; effectiveFrom: string; effectiveTo: string | null; shift: { id: string; code: string; name: string } | null; rotation: { id: string; name: string } | null }; status: Exclude<AssignmentStatus, "unassigned"> },
  versions: readonly VersionWindow[],
  today: string,
): ShownShift | null => {
  const { row, status } = picked;
  if (row.rotation && !row.shift) return { kind: "rotation", id: null, code: null, name: row.rotation.name, timing: null };
  if (!row.shift) return null;
  const onDate = status === "active" ? today : status === "upcoming" ? row.effectiveFrom : (row.effectiveTo ?? row.effectiveFrom);
  return { kind: "shift", id: row.shift.id, code: row.shift.code, name: row.shift.name, timing: timingOn(versions, row.shift.id, onDate) };
};

type Summary = { status: AssignmentStatus; assignment: AssignmentTableRow["assignment"]; shown: ShownShift | null };

/** The summary of each employee, from a fixed number of queries: their assignments, today's defaults and the shift versions. */
const summarize = async (ids: readonly string[], today: string): Promise<Map<string, Summary>> => {
  const result = new Map<string, Summary>();
  if (ids.length === 0) return result;
  const [assignmentRows, schedules] = await Promise.all([
    tenantPrisma.shiftAssignment.findMany({
      where: { employeeId: { in: [...ids] } },
      select: {
        id: true,
        employeeId: true,
        shiftId: true,
        rotationPatternId: true,
        effectiveFrom: true,
        effectiveTo: true,
        shift: { select: { id: true, code: true, name: true } },
        rotationPattern: { select: { id: true, name: true } },
      },
    }),
    scheduleForRange(ids, today, today, tenantPrisma),
  ]);

  const defaults = new Map<string, { id: string; code: string; name: string }>();
  for (const id of ids) {
    const day = schedules.get(id)?.[0];
    if (day?.source === "default" && day.shift) defaults.set(id, { id: day.shift.id, code: day.shift.code, name: day.shift.name });
  }

  const byEmployee = new Map<string, (typeof assignmentRows)[number][]>();
  for (const row of assignmentRows) {
    const list = byEmployee.get(row.employeeId) ?? [];
    list.push(row);
    byEmployee.set(row.employeeId, list);
  }

  const dated = (row: (typeof assignmentRows)[number]) => ({
    id: row.id,
    shiftId: row.shiftId,
    rotationPatternId: row.rotationPatternId,
    shift: row.shift,
    rotation: row.rotationPattern,
    effectiveFrom: isoOf(row.effectiveFrom) ?? "",
    effectiveTo: isoOf(row.effectiveTo),
  });

  const shiftIds = new Set<string>();
  for (const row of assignmentRows) if (row.shiftId) shiftIds.add(row.shiftId);
  for (const shift of defaults.values()) shiftIds.add(shift.id);
  const versionRows = shiftIds.size > 0
    ? await tenantPrisma.shiftVersion.findMany({
        where: { shiftId: { in: [...shiftIds] } },
        select: { shiftId: true, effectiveFrom: true, effectiveTo: true, startTime: true, endTime: true, crossesMidnight: true },
      })
    : [];
  const versions: VersionWindow[] = versionRows.map((version) => ({
    shiftId: version.shiftId,
    effectiveFrom: isoOf(version.effectiveFrom) ?? "",
    effectiveTo: isoOf(version.effectiveTo),
    startTime: version.startTime,
    endTime: version.endTime,
    crossesMidnight: version.crossesMidnight,
  }));

  for (const id of ids) {
    const picked = pickAssignment((byEmployee.get(id) ?? []).map(dated), today);
    const status: AssignmentStatus = picked ? picked.status : "unassigned";
    const assignment = picked
      ? {
          id: picked.row.id,
          shift: picked.row.shift,
          rotation: picked.row.rotation,
          effectiveFrom: picked.row.effectiveFrom,
          effectiveTo: picked.row.effectiveTo,
        }
      : null;
    result.set(id, { status, assignment, shown: shownShift(picked, defaults.get(id) ?? null, versions, today) });
  }
  return result;
};

/** The Assignments view: one page of employees in scope, with the filters applied. */
export const getAssignmentTable = async (ctx: ShiftContext, query: AssignmentTableQuery): Promise<AssignmentTablePage> => {
  const today = await tenantToday(tenantPrisma, ctx.tenantId);
  const visible = await resolveVisibleEmployeeIds(ctx.access, "attendance:read");
  const assignable = await resolveVisibleEmployeeIds(ctx.access, "roster:assign");
  const assignableSet = assignable === null ? null : new Set(assignable);
  // PLT-004: a protected administrator's roster is not assignable by someone without authority over them.
  const protectedBeyond = await protectedEmployeesBeyondAuthority(tenantPrisma, ctx.actorUserId, "change the roster of");
  const where = employeeWhere(query, visible);
  const select = {
    id: true,
    code: true,
    name: true,
    department: { select: { name: true } },
    branch: { select: { name: true } },
  } as const;

  let people: { id: string; code: string; name: string; department: { name: string } | null; branch: { name: string } | null }[];
  let total: number;
  let summaries: Map<string, Summary>;

  if (query.status || query.shiftId) {
    // Status and shift are derived, so every matching person is read first. Bounded, like the roster's shift filter.
    const all = await tenantPrisma.employee.findMany({ where, select, orderBy: { code: "asc" } });
    if (all.length > FILTER_LIMIT) {
      throw new AppError(400, "VALIDATION_ERROR", `Narrow the filters first: more than ${FILTER_LIMIT} people match`, query.status ? "status" : "shiftId");
    }
    summaries = await summarize(all.map((person) => person.id), today);
    const matching = all.filter((person) => {
      const summary = summaries.get(person.id);
      if (!summary) return false;
      if (query.status && summary.status !== query.status) return false;
      if (query.shiftId && summary.shown?.id !== query.shiftId) return false;
      return true;
    });
    total = matching.length;
    people = matching.slice((query.page - 1) * query.pageSize, query.page * query.pageSize);
  } else {
    total = await tenantPrisma.employee.count({ where });
    people = await tenantPrisma.employee.findMany({
      where,
      select,
      orderBy: { code: "asc" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    });
    summaries = await summarize(people.map((person) => person.id), today);
  }

  const rows: AssignmentTableRow[] = people.map((person) => {
    const summary = summaries.get(person.id) ?? { status: "unassigned" as const, assignment: null, shown: null };
    return {
      employee: {
        id: person.id,
        code: person.code,
        name: person.name,
        departmentName: person.department?.name ?? null,
        branchName: person.branch?.name ?? null,
      },
      canAssign: (assignableSet === null || assignableSet.has(person.id)) && !protectedBeyond.has(person.id),
      status: summary.status,
      assignment: summary.assignment,
      shown: summary.shown,
    };
  });

  return { today, page: query.page, pageSize: query.pageSize, total, rows };
};

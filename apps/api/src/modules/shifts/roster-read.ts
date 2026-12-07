// The roster screen's read model (spec 49 §12): one page of employees with, for each day of a week or a month, the schedule
// the central service answers (`scheduleForRange`) and the holiday that applies. Visibility is the caller's
// `attendance:read` scope; `canAssign` is the caller's `roster:assign` scope for the same person. Weekly offs are not built
// yet (spec 50), so every answer says `weeklyOff: "not_configured"` instead of guessing a day off.
import { protectedEmployeesBeyondAuthority } from "../../lib/access/target-protection.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { holidaysForRange, scheduleForRange } from "./schedule-loader.js";
import { addIsoDays } from "./zoned-time.js";
import { tenantToday, type ShiftContext } from "./common.js";
import type { HolidayAnswer } from "../holidays/index.js";

export type RosterView = "week" | "month";

export type RosterQuery = {
  view: RosterView;
  /** Any date inside the week or month shown. */
  date: string;
  q?: string;
  departmentId?: string;
  branchId?: string;
  shiftId?: string;
  page: number;
  pageSize: number;
};

export type RosterDay = {
  date: string;
  status: "scheduled" | "off" | "missing";
  missingReason: "no_schedule" | "no_version" | null;
  source: string | null;
  shift: { id: string; code: string; name: string } | null;
  startAt: string | null;
  endAt: string | null;
  overrideId: string | null;
  holiday: { kind: HolidayAnswer["kind"]; name: string | null } | null;
};

export type RosterRow = {
  employee: { id: string; code: string; name: string; departmentName: string | null; branchName: string | null };
  canAssign: boolean;
  days: RosterDay[];
};

export type RosterPage = {
  view: RosterView;
  from: string;
  to: string;
  today: string;
  weeklyOff: "not_configured";
  page: number;
  pageSize: number;
  total: number;
  rows: RosterRow[];
};

/** Filtering by shift needs every matching employee's schedule, so it is bounded; a narrower filter is asked for above this. */
const SHIFT_FILTER_LIMIT = 1000;

const dayOf = (iso: string): number => new Date(`${iso}T00:00:00Z`).getUTCDay();

export const rosterRange = (view: RosterView, date: string): { from: string; to: string } => {
  if (view === "week") {
    const offset = (dayOf(date) + 6) % 7; // Monday = 0
    const from = addIsoDays(date, -offset);
    return { from, to: addIsoDays(from, 6) };
  }
  const from = `${date.slice(0, 8)}01`;
  const next = new Date(`${from}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { from, to: addIsoDays(next.toISOString().slice(0, 10), -1) };
};

const daysBetween = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let day = from; day <= to; day = addIsoDays(day, 1)) out.push(day);
  return out;
};

/** The employee filters the roster and the assignments view share: scope, status, department, branch, name or code. */
export const employeeWhere = (query: Pick<RosterQuery, "q" | "departmentId" | "branchId">, visible: string[] | null, ids?: string[]) => ({
  status: { not: "exited" as const },
  ...(visible ? { id: { in: visible } } : {}),
  ...(ids ? { id: { in: ids } } : {}),
  ...(query.departmentId ? { departmentId: query.departmentId } : {}),
  ...(query.branchId ? { branchId: query.branchId } : {}),
  ...(query.q
    ? { OR: [{ name: { contains: query.q, mode: "insensitive" as const } }, { code: { contains: query.q, mode: "insensitive" as const } }] }
    : {}),
});

export const getRoster = async (ctx: ShiftContext, query: RosterQuery): Promise<RosterPage> => {
  const { from, to } = rosterRange(query.view, query.date);
  const days = daysBetween(from, to);
  const today = await tenantToday(tenantPrisma, ctx.tenantId);
  const visible = await resolveVisibleEmployeeIds(ctx.access, "attendance:read");
  const assignable = await resolveVisibleEmployeeIds(ctx.access, "roster:assign");
  const assignableSet = assignable === null ? null : new Set(assignable);
  // PLT-004: a protected administrator's roster is not assignable by someone without authority over them.
  const protectedBeyond = await protectedEmployeesBeyondAuthority(tenantPrisma, ctx.actorUserId, "change the roster of");

  let candidateIds: string[] | undefined;
  if (query.shiftId) {
    // A shift filter looks at the schedules of everyone matching the other filters, so it is bounded.
    const all = await tenantPrisma.employee.findMany({ where: employeeWhere(query, visible), select: { id: true }, orderBy: { code: "asc" } });
    if (all.length > SHIFT_FILTER_LIMIT) {
      throw new AppError(400, "VALIDATION_ERROR", `Narrow the filters first: more than ${SHIFT_FILTER_LIMIT} people match`, "shiftId");
    }
    const schedules = await scheduleForRange(
      all.map((row) => row.id),
      from,
      to,
      tenantPrisma,
    );
    candidateIds = all
      .map((row) => row.id)
      .filter((id) => (schedules.get(id) ?? []).some((day) => day.shift?.id === query.shiftId));
  }

  const where = employeeWhere(query, visible, candidateIds);
  const total = candidateIds?.length ?? (await tenantPrisma.employee.count({ where }));
  const people = await tenantPrisma.employee.findMany({
    where,
    orderBy: { code: "asc" },
    skip: (query.page - 1) * query.pageSize,
    take: query.pageSize,
    select: {
      id: true,
      code: true,
      name: true,
      department: { select: { name: true } },
      branch: { select: { name: true } },
    },
  });
  const ids = people.map((person) => person.id);
  const schedules = ids.length > 0 ? await scheduleForRange(ids, from, to, tenantPrisma) : new Map();

  const rows: RosterRow[] = [];
  for (const person of people) {
    const holidays = await holidaysForRange(person.id, from, to, tenantPrisma);
    const holidayByDate = new Map(holidays.map((holiday) => [holiday.date, holiday]));
    const results = schedules.get(person.id) ?? [];
    const byDate = new Map<string, (typeof results)[number]>(results.map((result: (typeof results)[number]) => [result.date, result]));
    rows.push({
      employee: {
        id: person.id,
        code: person.code,
        name: person.name,
        departmentName: person.department?.name ?? null,
        branchName: person.branch?.name ?? null,
      },
      canAssign: (assignableSet === null || assignableSet.has(person.id)) && !protectedBeyond.has(person.id),
      days: days.map((date) => {
        const result = byDate.get(date);
        const holiday = holidayByDate.get(date);
        return {
          date,
          status: result?.status ?? "missing",
          missingReason: result?.missingReason ?? null,
          source: result?.source ?? null,
          shift: result?.shift ? { id: result.shift.id, code: result.shift.code, name: result.shift.name } : null,
          startAt: result?.startAt ?? null,
          endAt: result?.endAt ?? null,
          overrideId: result?.overrideId ?? null,
          holiday: holiday && holiday.kind !== "none" ? { kind: holiday.kind, name: holiday.name } : null,
        };
      }),
    });
  }

  return { view: query.view, from, to, today, weeklyOff: "not_configured", page: query.page, pageSize: query.pageSize, total, rows };
};


export type RosterOptions = {
  today: string;
  departments: { id: string; name: string }[];
  branches: { id: string; name: string }[];
  /** Active shifts and published rotations: what can be assigned. */
  shifts: { id: string; code: string; name: string }[];
  rotations: { id: string; name: string; cycleDays: number }[];
};

/** The roster screen's choices: filters, and the shifts and published rotations an assignment may use. */
export const getRosterOptions = async (ctx: ShiftContext): Promise<RosterOptions> => {
  const [today, departments, branches, shifts, rotations] = await Promise.all([
    tenantToday(tenantPrisma, ctx.tenantId),
    tenantPrisma.department.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    tenantPrisma.branch.findMany({ where: { status: "active" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    tenantPrisma.shift.findMany({ where: { status: "active" }, select: { id: true, code: true, name: true }, orderBy: { code: "asc" } }),
    tenantPrisma.rotationPattern.findMany({ where: { status: "published" }, select: { id: true, name: true, steps: { select: { days: true } } }, orderBy: { name: "asc" } }),
  ]);
  return {
    today,
    departments,
    branches,
    shifts,
    rotations: rotations.map((rotation) => ({ id: rotation.id, name: rotation.name, cycleDays: rotation.steps.reduce((sum, step) => sum + step.days, 0) })),
  };
};

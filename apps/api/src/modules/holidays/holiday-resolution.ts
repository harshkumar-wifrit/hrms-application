// Which holidays apply to an employee on a date (spec 48, LVE-007, PRD §6.6 input, §14). The ONE place that reads the
// holiday tables for an employee: attendance, leave and approvals call `holidayFor` / `holidaysBetween` (exported by
// `./index.ts`) and never query the tables themselves.
//
// Resolution for a date D:
//   1. the employee's placement ON D, from spec 35's employment history (`projectionAsOf`) — never today's branch;
//   2. the published calendar assigned to that branch covering D; else the company default covering D (a fallback,
//      never an extra source: an employee never gets two calendars' holidays on one day); else NO calendar;
//   3. a mandatory holiday of that calendar on D → `holiday`;
//   4. else the employee's active pick of an optional holiday on D → `optional_picked`, if the pick is CONSUMED (D is
//      today or earlier: history is never rewritten) or still valid (its calendar is the one that applies on D and the
//      holiday is still optional on D);
//   5. else `none`.
// `calendarId` null on an answer means NO published calendar applies — missing configuration, which is NOT the same
// as a verified working day; attendance (spec 53) must treat it as "holidays not configured", not as "no holiday".
//
// Performance: a range costs a fixed number of queries (employee, events, assignments, holidays, picks, today) however
// long it is; the per-day work is in memory. Weekly offs are not holidays and are not resolved here (spec 50).
import { AppError } from "../../lib/errors.js";
import { resolvePolicy } from "../../lib/policy/resolve.js";
import {
  OPTIONAL_HOLIDAY_ELIGIBILITY,
  isEligibleForOptionalHolidays,
  type OptionalHolidayEligibility,
} from "../../lib/policy/types/optional-holiday-eligibility.js";
import { dateOfIso, isoDateOf } from "../../lib/dates.js";
import { tenantPrisma, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { loadTimeline, loadTimelines, tenantToday } from "../core-hr/employment-history-store.js";
import { PROJECTION_SELECT, projectionOf } from "../core-hr/employment-join.js";
import { projectionAsOf, type Projection, type TimelineEvent } from "../core-hr/employment-timeline.js";
import { MAX_RANGE_DAYS, eachDay, isIsoDate } from "./holiday-dates.js";

export type HolidayDb = Pick<
  TenantTransactionClient,
  "tenant" | "employee" | "employmentEvent" | "holidayCalendarAssignment" | "holiday" | "holidayCalendar" | "employeeOptionalHoliday" | "policyVersion"
>;

export type HolidayAnswerKind = "holiday" | "optional_picked" | "none";

export type HolidayAnswer = {
  /** `YYYY-MM-DD` */
  date: string;
  kind: HolidayAnswerKind;
  /** The holiday's name for `holiday` and `optional_picked`; null for `none`. */
  name: string | null;
  holidayId: string | null;
  /** The published calendar in force for the employee on this date; null = none applies (not configured). */
  calendarId: string | null;
  calendarSource: "branch" | "default" | null;
};

// ─── Placement ───────────────────────────────────────────────────────────────────────────────────

export type EmployeePlacement = { employeeId: string; tenantId: string; record: Projection; events: TimelineEvent[] };

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Employee not found");

/** The employee's history, once; the scoped client turns another tenant's id into "not found". */
export const loadPlacement = async (db: HolidayDb, employeeId: string): Promise<EmployeePlacement> => {
  const employee = await db.employee.findUnique({ where: { id: employeeId }, select: { ...PROJECTION_SELECT, tenantId: true } });
  if (!employee) throw notFound();
  return { employeeId, tenantId: employee.tenantId, record: projectionOf(employee), events: await loadTimeline(db, employeeId) };
};

export const placementOn = (placement: EmployeePlacement, date: string): Projection => projectionAsOf(placement.events, date, placement.record);

/** Many employees' histories in two queries (inside the caller's transaction), keyed by employee id. */
export const loadPlacements = async (db: HolidayDb, employeeIds: readonly string[]): Promise<Map<string, EmployeePlacement>> => {
  const ids = [...new Set(employeeIds)];
  if (ids.length === 0) return new Map();
  const [employees, timelines] = await Promise.all([
    db.employee.findMany({ where: { id: { in: ids } }, select: { ...PROJECTION_SELECT, id: true, tenantId: true } }),
    loadTimelines(ids, db),
  ]);
  return new Map(
    employees.map((employee) => [
      employee.id,
      { employeeId: employee.id, tenantId: employee.tenantId, record: projectionOf(employee), events: timelines.get(employee.id) ?? [] },
    ]),
  );
};

// ─── Calendars in force ──────────────────────────────────────────────────────────────────────────

export type ActiveAssignment = { calendarId: string; branchId: string | null; from: string; to: string };

/**
 * The active assignments (published calendars) overlapping `from`..`to` for these branches, plus every company default
 * in the range. One query. `branchIds` null = every branch.
 */
export const loadActiveAssignments = async (
  db: Pick<HolidayDb, "holidayCalendarAssignment">,
  branchIds: readonly string[] | null,
  from: string,
  to: string,
): Promise<ActiveAssignment[]> => {
  const rows = await db.holidayCalendarAssignment.findMany({
    where: {
      active: true,
      calendar: { status: "published" },
      effectiveFrom: { lte: dateOfIso(to) },
      effectiveTo: { gte: dateOfIso(from) },
      ...(branchIds === null ? {} : { OR: [{ branchId: null }, { branchId: { in: [...branchIds] } }] }),
    },
    select: { calendarId: true, branchId: true, effectiveFrom: true, effectiveTo: true },
  });
  return rows.map((row) => ({ calendarId: row.calendarId, branchId: row.branchId, from: isoDateOf(row.effectiveFrom), to: isoDateOf(row.effectiveTo) }));
};

/** The calendar for a branch (null = the employee has no branch) on a date: the branch's own, else the default, else none. */
export const calendarOn = (
  assignments: readonly ActiveAssignment[],
  branchId: string | null,
  date: string,
): { calendarId: string; source: "branch" | "default" } | null => {
  const covers = (a: ActiveAssignment) => a.from <= date && date <= a.to;
  if (branchId !== null) {
    const own = assignments.find((a) => a.branchId === branchId && covers(a));
    if (own) return { calendarId: own.calendarId, source: "branch" };
  }
  const fallback = assignments.find((a) => a.branchId === null && covers(a));
  return fallback ? { calendarId: fallback.calendarId, source: "default" } : null;
};

// ─── Eligibility for optional holidays ───────────────────────────────────────────────────────────

/** Is the employee, as placed on `date`, eligible to pick optional holidays under the policy in force on that date? */
export const optionalEligibilityOn = async (
  db: Pick<HolidayDb, "policyVersion">,
  tenantId: string,
  placement: Projection,
  date: string,
): Promise<{ eligible: boolean; versionId: string | null }> => {
  const policy = await resolvePolicy(tenantId, OPTIONAL_HOLIDAY_ELIGIBILITY, { entityId: placement.legalEntityId, branchId: placement.branchId }, date, db);
  return { eligible: isEligibleForOptionalHolidays(policy.config as OptionalHolidayEligibility, placement), versionId: policy.versionId };
};

/**
 * `optionalEligibilityOn` for many (placement, date) pairs: the policy in force depends only on the entity, the branch
 * and the date, so each such triple is resolved once and the department / designation check runs in memory.
 */
export const eligibilityResolver = (db: Pick<HolidayDb, "policyVersion">, tenantId: string) => {
  const policies = new Map<string, Promise<OptionalHolidayEligibility>>();
  return async (placement: Projection, date: string): Promise<boolean> => {
    const key = `${placement.legalEntityId ?? ""}|${placement.branchId ?? ""}|${date}`;
    let policy = policies.get(key);
    if (!policy) {
      policy = resolvePolicy(tenantId, OPTIONAL_HOLIDAY_ELIGIBILITY, { entityId: placement.legalEntityId, branchId: placement.branchId }, date, db).then(
        (resolved) => resolved.config as OptionalHolidayEligibility,
      );
      policies.set(key, policy);
    }
    return isEligibleForOptionalHolidays(await policy, placement);
  };
};

// ─── The service ─────────────────────────────────────────────────────────────────────────────────

const badRange = (message: string): AppError => new AppError(400, "VALIDATION_ERROR", message);

/**
 * Every date from `from` to `to` (inclusive, `YYYY-MM-DD`, at most two years), one answer per date, for an employee of
 * the current tenant (another tenant's id → 404).
 */
export const holidaysBetween = async (employeeId: string, from: string, to: string, db: HolidayDb = tenantPrisma): Promise<HolidayAnswer[]> => {
  if (!isIsoDate(from) || !isIsoDate(to)) throw badRange("Dates must be real calendar days as YYYY-MM-DD");
  if (from > to) throw badRange("The range must end on or after its start");
  const days = eachDay(from, to);
  if (days.length > MAX_RANGE_DAYS) throw badRange(`Ask for at most ${MAX_RANGE_DAYS} days at a time`);

  const placement = await loadPlacement(db, employeeId);
  const branchByDay = days.map((date) => placementOn(placement, date).branchId);
  const branchIds = [...new Set(branchByDay.filter((id): id is string => id !== null))];

  const [assignments, today, picks] = await Promise.all([
    loadActiveAssignments(db, branchIds, from, to),
    tenantToday(db, placement.tenantId),
    db.employeeOptionalHoliday.findMany({
      where: { employeeId, status: "active", date: { gte: dateOfIso(from), lte: dateOfIso(to) } },
      select: { holidayId: true, holidayName: true, calendarId: true, date: true },
    }),
  ]);
  const calendarByDay = days.map((date, index) => calendarOn(assignments, branchByDay[index]!, date));
  const calendarIds = [...new Set(calendarByDay.filter((c) => c !== null).map((c) => c!.calendarId))];

  const holidays = calendarIds.length
    ? await db.holiday.findMany({
        where: { calendarId: { in: calendarIds }, date: { gte: dateOfIso(from), lte: dateOfIso(to) } },
        select: { id: true, calendarId: true, date: true, name: true, kind: true },
      })
    : [];
  const holidayAt = new Map(holidays.map((h) => [`${h.calendarId}|${isoDateOf(h.date)}`, h]));
  const pickAt = new Map(picks.map((p) => [isoDateOf(p.date), p]));

  return days.map((date, index): HolidayAnswer => {
    const calendar = calendarByDay[index]!;
    const base = { date, calendarId: calendar?.calendarId ?? null, calendarSource: calendar?.source ?? null };
    const holiday = calendar ? holidayAt.get(`${calendar.calendarId}|${date}`) : undefined;
    if (holiday?.kind === "mandatory") return { ...base, kind: "holiday", name: holiday.name, holidayId: holiday.id };

    const pick = pickAt.get(date);
    if (pick) {
      const consumed = date <= today;
      const stillValid = holiday?.kind === "optional" && holiday.id === pick.holidayId && holiday.calendarId === pick.calendarId;
      if (consumed || stillValid) return { ...base, kind: "optional_picked", name: consumed ? pick.holidayName : holiday!.name, holidayId: pick.holidayId };
    }
    return { ...base, kind: "none", name: null, holidayId: null };
  });
};

/** One date: `{ kind: holiday | optional_picked | none, name }` (plus the calendar that applies, if any). */
export const holidayFor = async (employeeId: string, date: string, db: HolidayDb = tenantPrisma): Promise<HolidayAnswer> =>
  (await holidaysBetween(employeeId, date, date, db))[0]!;

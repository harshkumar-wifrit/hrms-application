// Holiday calendar administration (spec 48, `holiday:manage`): calendars by year, their holidays, branch and company
// default assignments, and publishing. The HR half of the holidays module; employees' picks are `optional-picks.ts`,
// and what applies to whom is `holiday-resolution.ts`.
//
// Rules, in one place:
//   * A DRAFT calendar affects nobody: edit it freely; no lock check, no `holiday.changed`.
//   * Publishing checks every assignment against the other published calendars (no branch — and no company default —
//     with two calendars on one day; the database's exclusion constraint is the backstop), refuses a change reaching
//     into a locked period, and refuses one that would leave employees' future picks invalid.
//   * A PUBLISHED calendar is changed in place: each change is checked against locked periods ON THE DAYS IT CHANGES,
//     for the legal entities whose employees it reaches (a company default reaches every entity); publishes
//     `holiday.changed` when it changes someone's holidays; and is refused while it would leave future picks invalid
//     (HR revokes them first) — except optional → mandatory, which revokes that holiday's future picks itself.
//   * A holiday with active picks cannot be moved or removed; a consumed pick is never undone.
//   * Every change is audited (`holiday.*`) in its own transaction; the exclusive config lock serialises them with
//     picks (see `holiday-locks.ts`).
// Nothing here knows any company's holidays: every name, date, allowance and assignment is the tenant's input.
import type {
  HolidayAssignmentView,
  HolidayCalendarListResponse,
  HolidayCalendarSummary,
  HolidayCalendarView,
  HolidayView as SharedHolidayView,
  HolidayAssignmentEndInput,
  HolidayAssignmentInput,
  HolidayCalendarCopyInput,
  HolidayCalendarCreateInput,
  HolidayCalendarUpdateInput,
  HolidayCreateInput,
  HolidayUpdateInput,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { addDaysToIso, dateOfIso, isoDateOf } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { tenantToday } from "../core-hr/employment-history-store.js";
import { eachDay, formatDay, isIsoDate, rangesOverlap, yearEnd, yearOf, yearStart } from "./holiday-dates.js";
import { publishHolidayChanged, type HolidayChangeType } from "./holiday-events.js";
import { assertNoLockedPeriod, lockHolidayConfig } from "./holiday-locks.js";
import { assertHolidayManager, refuseIfPicksInvalidated, revokePicks, type HolidayAdminContext } from "./optional-picks.js";

type Tx = TenantTransactionClient;

const notFound = (what = "Holiday calendar"): AppError => new AppError(404, "NOT_FOUND", `${what} not found`);
const invalid = (message: string, field?: string): AppError => new AppError(400, "VALIDATION_ERROR", message, field);
const conflict = (message: string, field?: string, details?: Record<string, unknown>): AppError => new AppError(409, "CONFLICT", message, field, details);

const dbMessage = (err: unknown): string => {
  if (!(err instanceof Error)) return "";
  const cause = err.cause as { message?: unknown; originalMessage?: unknown; originalCode?: unknown } | null | undefined;
  return [err.message, cause?.message, cause?.originalMessage, cause?.originalCode].filter((part) => typeof part === "string").join(" ");
};
const isAssignmentOverlap = (err: unknown): boolean => /HolidayCalendarAssignment_no_overlap|23P01/.test(dbMessage(err));
const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

/** Maps the database's backstops to the same answers the checks give, for a change that raced past them. */
const mapDbErrors = async <T>(run: () => Promise<T>, duplicate: string): Promise<T> => {
  try {
    return await run();
  } catch (err) {
    if (isAssignmentOverlap(err)) throw conflict("Another calendar was assigned to the same branch for some of those dates at the same time. Reload and try again.");
    if (isUniqueViolation(err)) throw conflict(duplicate);
    throw err;
  }
};

// ─── Views ───────────────────────────────────────────────────────────────────────────────────────

export type HolidayView = SharedHolidayView;
export type AssignmentView = HolidayAssignmentView;
export type CalendarView = HolidayCalendarView;

const loadView = async (db: Tx | typeof tenantPrisma, id: string): Promise<CalendarView> => {
  const calendar = await db.holidayCalendar.findUnique({
    where: { id },
    include: {
      holidays: { orderBy: { date: "asc" } },
      assignments: { orderBy: [{ effectiveFrom: "asc" }, { id: "asc" }], include: { branch: { select: { name: true } } } },
    },
  });
  if (!calendar) throw notFound();
  const picks = await db.employeeOptionalHoliday.groupBy({ by: ["holidayId"], where: { calendarId: id, status: "active" }, _count: { _all: true } });
  const pickCount = new Map(picks.map((p) => [p.holidayId, p._count._all]));
  return {
    id: calendar.id,
    name: calendar.name,
    year: calendar.year,
    optionalAllowance: calendar.optionalAllowance,
    status: calendar.status,
    isDefault: calendar.assignments.some((a) => a.branchId === null),
    copiedFromId: calendar.copiedFromId,
    publishedAt: calendar.publishedAt?.toISOString() ?? null,
    holidays: calendar.holidays.map((h) => ({
      id: h.id, calendarId: h.calendarId, date: isoDateOf(h.date), name: h.name, kind: h.kind, note: h.note, activePicks: pickCount.get(h.id) ?? 0,
    })),
    assignments: calendar.assignments.map((a) => ({
      id: a.id, calendarId: a.calendarId, branchId: a.branchId, branchName: a.branch?.name ?? null,
      effectiveFrom: isoDateOf(a.effectiveFrom), effectiveTo: isoDateOf(a.effectiveTo), active: a.active,
    })),
  };
};

/**
 * The year's calendars for the list (a fixed four queries however many there are), and what the PUBLISHED ones leave
 * uncovered: a year with no company default covering every day, and active branches left without any calendar on
 * some day. Drafts never count as coverage — they affect nobody.
 */
export const listCalendars = async (ctx: HolidayAdminContext, year: number): Promise<HolidayCalendarListResponse> => {
  assertHolidayManager(ctx.access);
  const [calendars, counts, assignments, branches] = await Promise.all([
    tenantPrisma.holidayCalendar.findMany({ where: { year }, orderBy: [{ name: "asc" }], select: { id: true, name: true, year: true, status: true, optionalAllowance: true } }),
    tenantPrisma.holiday.groupBy({ by: ["calendarId", "kind"], where: { calendar: { year } }, _count: { _all: true } }),
    tenantPrisma.holidayCalendarAssignment.findMany({
      where: { calendar: { year } },
      select: { calendarId: true, branchId: true, active: true, effectiveFrom: true, effectiveTo: true, branch: { select: { name: true } } },
    }),
    tenantPrisma.branch.findMany({ where: { status: "active" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const count = (calendarId: string, kind: "mandatory" | "optional") =>
    counts.find((c) => c.calendarId === calendarId && c.kind === kind)?._count._all ?? 0;

  const items: HolidayCalendarSummary[] = calendars.map((calendar) => {
    const own = assignments.filter((a) => a.calendarId === calendar.id);
    const branchMap = new Map(own.filter((a) => a.branchId !== null).map((a) => [a.branchId!, a.branch?.name ?? ""]));
    return {
      ...calendar,
      mandatoryCount: count(calendar.id, "mandatory"),
      optionalCount: count(calendar.id, "optional"),
      isDefault: own.some((a) => a.branchId === null),
      branches: [...branchMap].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    };
  });

  // Coverage, from active (published) assignments only: walk the year's days once.
  const active = assignments.filter((a) => a.active).map((a) => ({ branchId: a.branchId, from: isoDateOf(a.effectiveFrom), to: isoDateOf(a.effectiveTo) }));
  const days = eachDay(yearStart(year), yearEnd(year));
  const covered = (branchId: string | null, day: string) => active.some((a) => a.branchId === branchId && a.from <= day && day <= a.to);
  const defaultGaps = days.filter((day) => !covered(null, day));
  const uncoveredBranches = defaultGaps.length === 0 ? [] : branches.filter((branch) => defaultGaps.some((day) => !covered(branch.id, day)));
  return { year, items, coverage: { defaultCoversYear: defaultGaps.length === 0, uncoveredBranches } };
};

export const getCalendar = async (ctx: HolidayAdminContext, id: string): Promise<CalendarView> => {
  assertHolidayManager(ctx.access);
  return loadView(tenantPrisma, id);
};

/** What the Holidays screen chooses from: the tenant's branches, departments and designations, and today on its clock. */
export const getHolidayOptions = async (ctx: HolidayAdminContext) => {
  assertHolidayManager(ctx.access);
  const [branches, departments, designations, today] = await Promise.all([
    tenantPrisma.branch.findMany({ select: { id: true, name: true, code: true, status: true, legalEntity: { select: { name: true } } }, orderBy: { name: "asc" } }),
    tenantPrisma.department.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    tenantPrisma.designation.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    tenantToday(tenantPrisma, ctx.tenantId),
  ]);
  return {
    today,
    branches: branches.map((b) => ({ id: b.id, name: b.name, code: b.code, status: b.status, legalEntityName: b.legalEntity.name })),
    departments,
    designations,
  };
};

/** A calendar's ACTIVE picks dated after today — the reservations HR may have to revoke before a change. */
export const listFuturePicks = async (ctx: HolidayAdminContext, calendarId: string) => {
  assertHolidayManager(ctx.access);
  const calendar = await tenantPrisma.holidayCalendar.findUnique({ where: { id: calendarId }, select: { id: true } });
  if (!calendar) throw notFound();
  const today = await tenantToday(tenantPrisma, ctx.tenantId);
  const rows = await tenantPrisma.employeeOptionalHoliday.findMany({
    where: { calendarId, status: "active", date: { gt: dateOfIso(today) } },
    orderBy: [{ date: "asc" }, { pickedAt: "asc" }],
    take: 500,
    select: { id: true, date: true, holidayId: true, holidayName: true, employee: { select: { id: true, name: true, code: true } } },
  });
  return rows.map((r) => ({ id: r.id, date: isoDateOf(r.date), holidayId: r.holidayId, holidayName: r.holidayName, employee: r.employee }));
};

// ─── Shared pieces ───────────────────────────────────────────────────────────────────────────────

export type CalendarRow = { id: string; name: string; year: number; optionalAllowance: number; status: "draft" | "published" };

/** Takes the exclusive config lock, then reads the calendar (another tenant's id → 404). */
export const openCalendar = async (tx: Tx, ctx: HolidayAdminContext, id: string): Promise<CalendarRow> => {
  await lockHolidayConfig(tx, ctx.tenantId, "exclusive");
  const calendar = await tx.holidayCalendar.findUnique({ where: { id }, select: { id: true, name: true, year: true, optionalAllowance: true, status: true } });
  if (!calendar) throw notFound();
  return calendar;
};

/**
 * Who a published calendar reaches on `from`..`to`: its active assignments overlapping those days. `entityIds` null
 * = every entity (it is a company default on some of those days); `branchIds` null likewise. `reaches` false = nobody.
 */
const reachOf = async (tx: Tx, calendarId: string, from: string, to: string): Promise<{ reaches: boolean; entityIds: string[] | null; branchIds: string[] | null }> => {
  const rows = await tx.holidayCalendarAssignment.findMany({
    where: { calendarId, active: true, effectiveFrom: { lte: dateOfIso(to) }, effectiveTo: { gte: dateOfIso(from) } },
    select: { branchId: true },
  });
  if (rows.length === 0) return { reaches: false, entityIds: [], branchIds: [] };
  if (rows.some((row) => row.branchId === null)) return { reaches: true, entityIds: null, branchIds: null };
  const branchIds = [...new Set(rows.map((row) => row.branchId!))];
  const branches = await tx.branch.findMany({ where: { id: { in: branchIds } }, select: { legalEntityId: true } });
  return { reaches: true, entityIds: [...new Set(branches.map((b) => b.legalEntityId))], branchIds };
};

const entitiesOfBranch = async (tx: Tx, branchId: string | null): Promise<string[] | null> => {
  if (branchId === null) return null;
  const branch = await tx.branch.findUnique({ where: { id: branchId }, select: { legalEntityId: true } });
  return branch ? [branch.legalEntityId] : [];
};

const assertDateInYear = (date: string, year: number, field = "date"): void => {
  if (!isIsoDate(date)) throw invalid("Enter a real date as YYYY-MM-DD", field);
  if (yearOf(date) !== year) throw invalid(`The date must be in ${year}, the calendar's year`, field);
};

export const audit = (tx: Tx, ctx: HolidayAdminContext, action: string, recordType: string, recordId: string, diff: AuditDiff, reason?: string) =>
  writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId, action, recordType, recordId, diff, ...(reason ? { reason } : {}) });

// ─── Calendars ───────────────────────────────────────────────────────────────────────────────────

export const createCalendar = async (ctx: HolidayAdminContext, input: HolidayCalendarCreateInput): Promise<CalendarView> => {
  assertHolidayManager(ctx.access);
  return mapDbErrors(
    () =>
      tenantTransaction(async (tx) => {
        await lockHolidayConfig(tx, ctx.tenantId, "exclusive");
        const created = await tx.holidayCalendar.create({
          data: { tenantId: ctx.tenantId, name: input.name, year: input.year, optionalAllowance: input.optionalAllowance, createdBy: ctx.actorUserId },
        });
        await audit(tx, ctx, "holiday.calendar.created", "HolidayCalendar", created.id, {
          name: { from: null, to: created.name },
          year: { from: null, to: created.year },
          optionalAllowance: { from: null, to: created.optionalAllowance },
        });
        return loadView(tx, created.id);
      }),
    "A calendar with that name already exists for that year",
  );
};

/**
 * A new DRAFT for `year` with the source's holidays on the same day and month (dates stay editable) and its allowance.
 * Assignments are not copied: where the new calendar applies is chosen again. A 29 February with no counterpart in
 * `year` is skipped and reported, never moved to another day.
 */
export const copyCalendar = async (
  ctx: HolidayAdminContext,
  sourceId: string,
  input: HolidayCalendarCopyInput,
): Promise<{ calendar: CalendarView; skipped: { date: string; name: string }[] }> => {
  assertHolidayManager(ctx.access);
  return mapDbErrors(
    () =>
      tenantTransaction(async (tx) => {
        const source = await openCalendar(tx, ctx, sourceId);
        if (input.year === source.year) throw invalid("Copy into a different year", "year");
        const holidays = await tx.holiday.findMany({ where: { calendarId: source.id }, orderBy: { date: "asc" } });
        const created = await tx.holidayCalendar.create({
          data: { tenantId: ctx.tenantId, name: input.name, year: input.year, optionalAllowance: source.optionalAllowance, copiedFromId: source.id, createdBy: ctx.actorUserId },
        });
        const skipped: { date: string; name: string }[] = [];
        const rows: Prisma.HolidayCreateManyInput[] = [];
        for (const holiday of holidays) {
          const from = isoDateOf(holiday.date);
          const to = `${String(input.year).padStart(4, "0")}${from.slice(4)}`;
          if (!isIsoDate(to)) {
            skipped.push({ date: from, name: holiday.name });
            continue;
          }
          rows.push({ tenantId: ctx.tenantId, calendarId: created.id, date: dateOfIso(to), name: holiday.name, kind: holiday.kind, note: holiday.note, createdBy: ctx.actorUserId });
        }
        if (rows.length > 0) await tx.holiday.createMany({ data: rows });
        await audit(tx, ctx, "holiday.calendar.created", "HolidayCalendar", created.id, {
          name: { from: null, to: created.name },
          year: { from: null, to: created.year },
          optionalAllowance: { from: null, to: created.optionalAllowance },
          copiedFrom: { from: null, to: `${source.name} (${source.year})` },
          holidays: { from: null, to: rows.length },
          ...(skipped.length ? { skipped: { from: null, to: skipped.map((s) => s.date) } } : {}),
        });
        return { calendar: await loadView(tx, created.id), skipped };
      }),
    "A calendar with that name already exists for that year",
  );
};

export const updateCalendar = async (ctx: HolidayAdminContext, id: string, input: HolidayCalendarUpdateInput): Promise<CalendarView> => {
  assertHolidayManager(ctx.access);
  return mapDbErrors(
    () =>
      tenantTransaction(async (tx) => {
        const calendar = await openCalendar(tx, ctx, id);
        const diff: AuditDiff = {};
        if (input.name !== undefined && input.name !== calendar.name) diff.name = { from: calendar.name, to: input.name };
        const allowanceChanges = input.optionalAllowance !== undefined && input.optionalAllowance !== calendar.optionalAllowance;
        if (allowanceChanges) diff.optionalAllowance = { from: calendar.optionalAllowance, to: input.optionalAllowance! };
        if (Object.keys(diff).length === 0) return loadView(tx, id);

        await tx.holidayCalendar.update({ where: { id }, data: { name: input.name, optionalAllowance: input.optionalAllowance } });
        if (calendar.status === "published" && allowanceChanges) {
          // A lower allowance must not strand reservations already made: HR revokes them first.
          await refuseIfPicksInvalidated(tx, ctx.tenantId, `Lowering the allowance to ${input.optionalAllowance}`);
        }
        await audit(tx, ctx, "holiday.calendar.updated", "HolidayCalendar", id, diff);
        if (calendar.status === "published" && allowanceChanges) {
          const reach = await reachOf(tx, id, yearStart(calendar.year), yearEnd(calendar.year));
          if (reach.reaches) {
            await publishHolidayChanged(tx, ctx.tenantId, {
              calendarId: id, changeType: "allowance_changed", from: yearStart(calendar.year), to: yearEnd(calendar.year), branchIds: reach.branchIds,
            });
          }
        }
        return loadView(tx, id);
      }),
    "A calendar with that name already exists for that year",
  );
};

/**
 * Makes a draft calendar apply. Refused while an assignment would give a branch (or the company default) two calendars
 * on one day, touch a locked period, or leave future picks invalid (e.g. a new branch calendar replacing the default
 * someone picked from).
 */
export const publishCalendar = async (ctx: HolidayAdminContext, id: string): Promise<CalendarView> => {
  assertHolidayManager(ctx.access);
  return mapDbErrors(
    () =>
      tenantTransaction(async (tx) => {
        const calendar = await openCalendar(tx, ctx, id);
        if (calendar.status === "published") throw conflict("This calendar is already published");
        const assignments = await tx.holidayCalendarAssignment.findMany({ where: { calendarId: id }, orderBy: { effectiveFrom: "asc" } });

        for (const assignment of assignments) {
          const from = isoDateOf(assignment.effectiveFrom);
          const to = isoDateOf(assignment.effectiveTo);
          const clash = await tx.holidayCalendarAssignment.findFirst({
            where: { active: true, branchId: assignment.branchId, effectiveFrom: { lte: assignment.effectiveTo }, effectiveTo: { gte: assignment.effectiveFrom } },
            select: { calendar: { select: { name: true } }, effectiveFrom: true, effectiveTo: true },
          });
          if (clash) {
            const target = assignment.branchId === null ? "The company default" : "That branch";
            throw conflict(
              `${target} already has "${clash.calendar.name}" from ${formatDay(isoDateOf(clash.effectiveFrom))} to ${formatDay(isoDateOf(clash.effectiveTo))}. End that assignment before publishing.`,
              "assignments",
            );
          }
          await assertNoLockedPeriod(tx, ctx.tenantId, await entitiesOfBranch(tx, assignment.branchId), from, to, "Publishing this calendar", "assignments");
        }

        await tx.holidayCalendar.update({ where: { id }, data: { status: "published", publishedAt: new Date(), publishedBy: ctx.actorUserId } });
        await tx.holidayCalendarAssignment.updateMany({ where: { calendarId: id }, data: { active: true } });
        await refuseIfPicksInvalidated(tx, ctx.tenantId, "Publishing this calendar");

        await audit(tx, ctx, "holiday.calendar.published", "HolidayCalendar", id, {
          status: { from: "draft", to: "published" },
          assignments: { from: null, to: assignments.length },
        });
        if (assignments.length > 0) {
          const from = assignments.map((a) => isoDateOf(a.effectiveFrom)).sort()[0]!;
          const to = assignments.map((a) => isoDateOf(a.effectiveTo)).sort().at(-1)!;
          const holidayDates = (await tx.holiday.findMany({ where: { calendarId: id }, select: { date: true } })).map((h) => isoDateOf(h.date));
          await publishHolidayChanged(tx, ctx.tenantId, {
            calendarId: id,
            changeType: "calendar_published",
            dates: holidayDates,
            from,
            to,
            branchIds: assignments.some((a) => a.branchId === null) ? null : assignments.map((a) => a.branchId!),
          });
        }
        return loadView(tx, id);
      }),
    "Conflicting calendar",
  );
};

// ─── Holidays ────────────────────────────────────────────────────────────────────────────────────

/** Lock check and event for a change on `dates` of a calendar — nothing for a draft, or for days it reaches nobody. */
export const effectOnDates = async (
  tx: Tx,
  ctx: HolidayAdminContext,
  calendar: CalendarRow,
  dates: readonly string[],
  what: string,
): Promise<{ notify: (changeType: HolidayChangeType) => Promise<void> }> => {
  const none = { notify: async () => undefined };
  if (calendar.status !== "published") return none;
  const sorted = [...dates].sort();
  const reaches: { date: string; branchIds: string[] | null }[] = [];
  for (const date of sorted) {
    const reach = await reachOf(tx, calendar.id, date, date);
    if (!reach.reaches) continue;
    await assertNoLockedPeriod(tx, ctx.tenantId, reach.entityIds, date, date, what, "date");
    reaches.push({ date, branchIds: reach.branchIds });
  }
  if (reaches.length === 0) return none;
  const branchIds = reaches.some((r) => r.branchIds === null) ? null : [...new Set(reaches.flatMap((r) => r.branchIds!))];
  return {
    notify: (changeType) =>
      publishHolidayChanged(tx, ctx.tenantId, {
        calendarId: calendar.id, changeType, dates: reaches.map((r) => r.date), from: reaches[0]!.date, to: reaches.at(-1)!.date, branchIds,
      }),
  };
};

/** The lock refusal a change on `date` of this calendar would get (PLT-007), or null: for a preview, which writes nothing. */
export const lockProblemOn = async (tx: Tx, ctx: HolidayAdminContext, calendar: CalendarRow, date: string, what: string): Promise<string | null> => {
  if (calendar.status !== "published") return null;
  const reach = await reachOf(tx, calendar.id, date, date);
  if (!reach.reaches) return null;
  try {
    await assertNoLockedPeriod(tx, ctx.tenantId, reach.entityIds, date, date, what);
    return null;
  } catch (err) {
    if (err instanceof AppError && err.status === 409) return err.message;
    throw err;
  }
};

export const addHoliday = async (ctx: HolidayAdminContext, calendarId: string, input: HolidayCreateInput): Promise<HolidayView> => {
  assertHolidayManager(ctx.access);
  return mapDbErrors(
    () =>
      tenantTransaction(async (tx) => {
        const calendar = await openCalendar(tx, ctx, calendarId);
        assertDateInYear(input.date, calendar.year);
        const existing = await tx.holiday.findFirst({ where: { calendarId, date: dateOfIso(input.date) }, select: { name: true } });
        if (existing) throw conflict(`${formatDay(input.date)} is already "${existing.name}" in this calendar`, "date");
        const effect = await effectOnDates(tx, ctx, calendar, [input.date], "Adding a holiday");

        const created = await tx.holiday.create({
          data: { tenantId: ctx.tenantId, calendarId, date: dateOfIso(input.date), name: input.name, kind: input.kind, note: input.note, createdBy: ctx.actorUserId },
        });
        await audit(tx, ctx, "holiday.created", "Holiday", created.id, {
          calendar: { from: null, to: calendar.name },
          date: { from: null, to: input.date },
          name: { from: null, to: input.name },
          kind: { from: null, to: input.kind },
          ...(input.note ? { note: { from: null, to: input.note } } : {}),
        });
        await effect.notify("holiday_added");
        return { id: created.id, calendarId, date: input.date, name: created.name, kind: created.kind, note: created.note, activePicks: 0 };
      }),
    "That date already has a holiday in this calendar",
  );
};

export const updateHoliday = async (ctx: HolidayAdminContext, holidayId: string, input: HolidayUpdateInput): Promise<HolidayView> => {
  assertHolidayManager(ctx.access);
  return mapDbErrors(
    () =>
      tenantTransaction(async (tx) => {
        await lockHolidayConfig(tx, ctx.tenantId, "exclusive");
        const holiday = await tx.holiday.findUnique({ where: { id: holidayId } });
        if (!holiday) throw notFound("Holiday");
        const calendar = await openCalendar(tx, ctx, holiday.calendarId);
        const oldDate = isoDateOf(holiday.date);
        const newDate = input.date ?? oldDate;
        const moves = newDate !== oldDate;
        const newKind = input.kind ?? holiday.kind;
        const kindChanges = newKind !== holiday.kind;
        if (moves) {
          assertDateInYear(newDate, calendar.year);
          const taken = await tx.holiday.findFirst({ where: { calendarId: calendar.id, date: dateOfIso(newDate), id: { not: holidayId } }, select: { name: true } });
          if (taken) throw conflict(`${formatDay(newDate)} is already "${taken.name}" in this calendar`, "date");
        }

        const picks = await tx.employeeOptionalHoliday.findMany({ where: { holidayId, status: "active" }, select: { id: true, employeeId: true, date: true, holidayName: true } });
        if (moves && picks.length > 0) {
          throw conflict(`${picks.length} employee${picks.length === 1 ? " has" : "s have"} picked this holiday. Revoke those picks before moving it.`, "date", { picks: picks.length });
        }
        const today = await tenantToday(tx, ctx.tenantId);
        if (kindChanges && newKind === "mandatory" && picks.length > 0 && oldDate <= today) {
          throw conflict("Employees have already taken this optional holiday; it can no longer become mandatory.", "kind");
        }

        // Only the date and the kind change who has a holiday when; a new name or note changes nobody's day.
        const changedDates = moves ? [oldDate, newDate] : kindChanges ? [oldDate] : [];
        const effect = await effectOnDates(tx, ctx, calendar, changedDates, moves ? "Moving this holiday" : "Changing this holiday's kind");

        const updated = await tx.holiday.update({
          where: { id: holidayId },
          data: { date: dateOfIso(newDate), name: input.name, kind: newKind, note: input.note === undefined ? undefined : input.note },
        });
        if (input.name !== undefined && input.name !== holiday.name) {
          await tx.employeeOptionalHoliday.updateMany({ where: { holidayId, status: "active" }, data: { holidayName: input.name } });
        }
        if (kindChanges && newKind === "mandatory" && picks.length > 0) {
          // Optional → mandatory: the day becomes everyone's holiday, so the picks are given back (explicitly, audited).
          await revokePicks(
            tx,
            ctx,
            picks.map((p) => ({
              pickId: p.id, employeeId: p.employeeId, date: isoDateOf(p.date), holidayName: updated.name, calendarId: calendar.id,
              reason: "It is now a mandatory holiday for everyone",
            })),
          );
        }
        if (calendar.status === "published") await refuseIfPicksInvalidated(tx, ctx.tenantId, "This change");

        const diff: AuditDiff = {};
        if (moves) diff.date = { from: oldDate, to: newDate };
        if (input.name !== undefined && input.name !== holiday.name) diff.name = { from: holiday.name, to: input.name };
        if (kindChanges) diff.kind = { from: holiday.kind, to: newKind };
        if (input.note !== undefined && input.note !== holiday.note) diff.note = { from: holiday.note, to: input.note };
        if (Object.keys(diff).length > 0) await audit(tx, ctx, "holiday.updated", "Holiday", holidayId, { calendar: { from: calendar.name, to: calendar.name }, ...diff });
        if (moves) await effect.notify("holiday_moved");
        else if (kindChanges) await effect.notify("holiday_kind_changed");

        const remaining = await tx.employeeOptionalHoliday.count({ where: { holidayId, status: "active" } });
        return { id: updated.id, calendarId: updated.calendarId, date: newDate, name: updated.name, kind: updated.kind, note: updated.note, activePicks: remaining };
      }),
    "That date already has a holiday in this calendar",
  );
};

export const removeHoliday = async (ctx: HolidayAdminContext, holidayId: string): Promise<void> => {
  assertHolidayManager(ctx.access);
  await tenantTransaction(async (tx) => {
    await lockHolidayConfig(tx, ctx.tenantId, "exclusive");
    const holiday = await tx.holiday.findUnique({ where: { id: holidayId } });
    if (!holiday) throw notFound("Holiday");
    const calendar = await openCalendar(tx, ctx, holiday.calendarId);
    const date = isoDateOf(holiday.date);
    const picks = await tx.employeeOptionalHoliday.count({ where: { holidayId, status: "active" } });
    if (picks > 0) throw conflict(`${picks} employee${picks === 1 ? " has" : "s have"} picked this holiday. Revoke those picks before removing it.`, undefined, { picks });
    const effect = await effectOnDates(tx, ctx, calendar, [date], "Removing a holiday");
    await tx.holiday.delete({ where: { id: holidayId } });
    await audit(tx, ctx, "holiday.deleted", "Holiday", holidayId, {
      calendar: { from: calendar.name, to: calendar.name },
      date: { from: date, to: null },
      name: { from: holiday.name, to: null },
      kind: { from: holiday.kind, to: null },
    });
    await effect.notify("holiday_removed");
  });
};

// ─── Assignments ─────────────────────────────────────────────────────────────────────────────────

const assignmentAction = (branchId: string | null, ending: boolean): string =>
  branchId === null ? "holiday.default.changed" : ending ? "holiday.branch.unassigned" : "holiday.branch.assigned";

/**
 * Applies the calendar to a branch (or as the company default, `branchId` null) for a range inside its year — the
 * whole year unless narrowed. On a published calendar it takes effect at once, so it is checked like a publish.
 */
export const assignCalendar = async (ctx: HolidayAdminContext, calendarId: string, input: HolidayAssignmentInput): Promise<AssignmentView> => {
  assertHolidayManager(ctx.access);
  return mapDbErrors(
    () =>
      tenantTransaction(async (tx) => {
        const calendar = await openCalendar(tx, ctx, calendarId);
        const from = input.effectiveFrom ?? yearStart(calendar.year);
        const to = input.effectiveTo ?? yearEnd(calendar.year);
        assertDateInYear(from, calendar.year, "effectiveFrom");
        assertDateInYear(to, calendar.year, "effectiveTo");
        if (from > to) throw invalid("The assignment must end on or after it starts", "effectiveTo");

        let branchName = "Company default";
        if (input.branchId !== null) {
          // The scoped client and the composite foreign key both refuse another tenant's branch.
          const branch = await tx.branch.findUnique({ where: { id: input.branchId }, select: { name: true, status: true } });
          if (!branch) throw invalid("Choose a branch from your company", "branchId");
          if (branch.status !== "active") throw invalid("That branch is inactive", "branchId");
          branchName = branch.name;
        }
        const own = await tx.holidayCalendarAssignment.findMany({ where: { calendarId, branchId: input.branchId }, select: { effectiveFrom: true, effectiveTo: true } });
        if (own.some((a) => rangesOverlap({ from, to }, { from: isoDateOf(a.effectiveFrom), to: isoDateOf(a.effectiveTo) }))) {
          throw conflict(`This calendar is already assigned to ${input.branchId === null ? "the company default" : "that branch"} for some of those dates`, "effectiveFrom");
        }

        const published = calendar.status === "published";
        if (published) {
          const clash = await tx.holidayCalendarAssignment.findFirst({
            where: { active: true, branchId: input.branchId, effectiveFrom: { lte: dateOfIso(to) }, effectiveTo: { gte: dateOfIso(from) } },
            select: { calendar: { select: { name: true } }, effectiveFrom: true, effectiveTo: true },
          });
          if (clash) {
            throw conflict(
              `${branchName} already has "${clash.calendar.name}" from ${formatDay(isoDateOf(clash.effectiveFrom))} to ${formatDay(isoDateOf(clash.effectiveTo))}. End that assignment first.`,
              "branchId",
            );
          }
          await assertNoLockedPeriod(tx, ctx.tenantId, await entitiesOfBranch(tx, input.branchId), from, to, "Assigning this calendar", "effectiveFrom");
        }

        const created = await tx.holidayCalendarAssignment.create({
          data: { tenantId: ctx.tenantId, calendarId, branchId: input.branchId, effectiveFrom: dateOfIso(from), effectiveTo: dateOfIso(to), active: published, createdBy: ctx.actorUserId },
        });
        if (published) await refuseIfPicksInvalidated(tx, ctx.tenantId, "This assignment");
        await audit(tx, ctx, assignmentAction(input.branchId, false), "HolidayCalendarAssignment", created.id, {
          calendar: { from: null, to: calendar.name },
          branch: { from: null, to: branchName },
          effectiveFrom: { from: null, to: from },
          effectiveTo: { from: null, to: to },
        });
        if (published) {
          await publishHolidayChanged(tx, ctx.tenantId, {
            calendarId, changeType: input.branchId === null ? "default_changed" : "assignment_changed", from, to, branchIds: input.branchId === null ? null : [input.branchId],
          });
        }
        return { id: created.id, calendarId, branchId: created.branchId, branchName: input.branchId === null ? null : branchName, effectiveFrom: from, effectiveTo: to, active: created.active };
      }),
    "Conflicting assignment",
  );
};

/**
 * Ends an assignment on `effectiveTo` (its new last day), or removes it (`null`). An assignment that has been in force
 * keeps its row — history stays resolvable — so only a draft calendar's, or one that has not started yet, is removed.
 */
export const endAssignment = async (ctx: HolidayAdminContext, assignmentId: string, input: HolidayAssignmentEndInput): Promise<AssignmentView | null> => {
  assertHolidayManager(ctx.access);
  return tenantTransaction(async (tx) => {
    await lockHolidayConfig(tx, ctx.tenantId, "exclusive");
    const assignment = await tx.holidayCalendarAssignment.findUnique({ where: { id: assignmentId }, include: { branch: { select: { name: true } } } });
    if (!assignment) throw notFound("Assignment");
    const calendar = await openCalendar(tx, ctx, assignment.calendarId);
    const from = isoDateOf(assignment.effectiveFrom);
    const to = isoDateOf(assignment.effectiveTo);
    const published = calendar.status === "published" && assignment.active;
    const today = await tenantToday(tx, ctx.tenantId);

    let removedFrom: string;
    let result: AssignmentView | null;
    if (input.effectiveTo === null) {
      if (published && from <= today) throw conflict("This assignment has been in force; end it on a date instead of removing it, so its history stays.", "effectiveTo");
      removedFrom = from;
      if (published) await assertNoLockedPeriod(tx, ctx.tenantId, await entitiesOfBranch(tx, assignment.branchId), from, to, "Removing this assignment", "effectiveTo");
      await tx.holidayCalendarAssignment.delete({ where: { id: assignmentId } });
      result = null;
    } else {
      const newTo = input.effectiveTo;
      if (!isIsoDate(newTo)) throw invalid("Enter a real date as YYYY-MM-DD", "effectiveTo");
      if (newTo < from || newTo >= to) throw invalid(`Choose a last day from ${formatDay(from)} to ${formatDay(addDaysToIso(to, -1))}`, "effectiveTo");
      removedFrom = addDaysToIso(newTo, 1);
      if (published) await assertNoLockedPeriod(tx, ctx.tenantId, await entitiesOfBranch(tx, assignment.branchId), removedFrom, to, "Ending this assignment", "effectiveTo");
      const updated = await tx.holidayCalendarAssignment.update({ where: { id: assignmentId }, data: { effectiveTo: dateOfIso(newTo) } });
      result = { id: updated.id, calendarId: updated.calendarId, branchId: updated.branchId, branchName: assignment.branch?.name ?? null, effectiveFrom: from, effectiveTo: newTo, active: updated.active };
    }
    if (published) await refuseIfPicksInvalidated(tx, ctx.tenantId, input.effectiveTo === null ? "Removing this assignment" : "Ending this assignment");

    await audit(tx, ctx, assignmentAction(assignment.branchId, true), "HolidayCalendarAssignment", assignmentId, {
      calendar: { from: calendar.name, to: calendar.name },
      branchId: { from: assignment.branchId, to: assignment.branchId },
      effectiveTo: { from: to, to: input.effectiveTo },
    });
    if (published) {
      await publishHolidayChanged(tx, ctx.tenantId, {
        calendarId: calendar.id,
        changeType: assignment.branchId === null ? "default_changed" : "assignment_changed",
        from: removedFrom,
        to,
        branchIds: assignment.branchId === null ? null : [assignment.branchId],
      });
    }
    return result;
  });
};

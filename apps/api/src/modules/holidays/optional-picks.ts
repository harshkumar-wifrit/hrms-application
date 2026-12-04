// Optional (restricted) holidays: an employee's picks, their annual consumption, and keeping future picks valid when
// what they depend on changes (spec 48).
//
// Rules, in one place:
//   * A pick needs: a published calendar's OPTIONAL holiday, dated strictly after today on the tenant's clock; that
//     calendar is the one applying to the employee ON THAT DATE (as-of placement); the employee is active and eligible
//     (`optional_holiday_eligibility`) on that date; no other active pick on that date; and a free pick in the year.
//   * Consumption is per employee and CALENDAR YEAR, across every calendar and branch they had: the active picks dated in
//     that year (consumed = dated today or earlier, reserved = later). It never resets on a transfer. A pick on a date is
//     allowed while `active picks in the year < the allowance of the calendar applying on that date`, so after a transfer
//     a higher allowance gives more (2 → 4 with 1 used: 3 left) and a lower one gives none (4 → 2 with 3 used: 0 left);
//     consumed picks are never undone. No approval: a valid pick is in force at once (spec 48; F-11 pending sign-off).
//   * A pick is cancelled by the employee strictly before its date; never after (it is consumed).
//   * When a change makes FUTURE picks invalid, they are resolved explicitly: HR changes to calendars are REFUSED until
//     HR revokes the picks (`revokeOptionalPick`); a transfer, an eligibility change and an optional → mandatory change
//     REVOKE them (reason recorded, audited, the employee notified). Picks are never moved to another date or calendar,
//     and consumed picks are never touched.
import { EmployeeStatus } from "@hrms/shared";
import { writeAudit } from "../../lib/audit.js";
import { dateOfIso, isoDateOf } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { can, type Access } from "../../lib/access/rbac.js";
import { notify } from "../../lib/notify/notify.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { tenantToday } from "../core-hr/employment-history-store.js";
import { formatDay, yearEnd, yearOf, yearStart } from "./holiday-dates.js";
import { publishHolidayChanged } from "./holiday-events.js";
import { assertNoLockedPeriod, lockEmployeeYear, lockHolidayConfig } from "./holiday-locks.js";
import {
  calendarOn,
  eligibilityResolver,
  loadActiveAssignments,
  loadPlacement,
  loadPlacements,
  optionalEligibilityOn,
  placementOn,
  type HolidayDb,
} from "./holiday-resolution.js";

/** An employee acting for themselves: `employeeId` is the session's own employee, never a value from the request. */
export type EmployeeSelfContext = { tenantId: string; actorUserId: string; employeeId: string };
/** HR acting with `holiday:manage`. */
export type HolidayAdminContext = { tenantId: string; actorUserId: string; access: Access };

export const HOLIDAY_PICK_REVOKED_NOTICE = "HOLIDAY-PICK-REVOKED";

export type OptionalPickView = {
  id: string;
  employeeId: string;
  holidayId: string;
  holidayName: string;
  calendarId: string;
  date: string;
  status: "active" | "cancelled" | "revoked";
  pickedAt: string;
  cancelledAt: string | null;
  cancelReason: string | null;
};

type PickRow = {
  id: string;
  employeeId: string;
  holidayId: string;
  holidayName: string;
  calendarId: string;
  date: Date;
  status: "active" | "cancelled" | "revoked";
  pickedAt: Date;
  cancelledAt: Date | null;
  cancelReason: string | null;
};

const toView = (row: PickRow): OptionalPickView => ({
  id: row.id,
  employeeId: row.employeeId,
  holidayId: row.holidayId,
  holidayName: row.holidayName,
  calendarId: row.calendarId,
  date: isoDateOf(row.date),
  status: row.status,
  pickedAt: row.pickedAt.toISOString(),
  cancelledAt: row.cancelledAt?.toISOString() ?? null,
  cancelReason: row.cancelReason,
});

const notFound = (what = "Holiday"): AppError => new AppError(404, "NOT_FOUND", `${what} not found`);
const invalid = (message: string, field?: string): AppError => new AppError(400, "VALIDATION_ERROR", message, field);
const conflict = (message: string, field?: string, details?: Record<string, unknown>): AppError =>
  new AppError(409, "CONFLICT", message, field, details);

export const assertHolidayManager = (access: Access): void => {
  if (can(access, "holiday:manage") === "none") throw new AppError(403, "FORBIDDEN", "Holiday calendar permission required");
};

const dbMessage = (err: unknown): string => {
  if (!(err instanceof Error)) return "";
  const cause = err.cause as { message?: unknown; originalMessage?: unknown } | null | undefined;
  return [err.message, cause?.message, cause?.originalMessage].filter((part) => typeof part === "string").join(" ");
};
const isDuplicateActivePick = (err: unknown): boolean =>
  /EmployeeOptionalHoliday_one_active_per_date/.test(dbMessage(err)) || (err as { code?: unknown } | null)?.code === "P2002";

/**
 * Serialises with employment-history writes on the same employee (they hold FOR NO KEY UPDATE) — so a transfer and a
 * pick never interleave — while two picks of different employees stay concurrent. Taken BEFORE the config lock.
 */
const shareEmployee = async (tx: TenantTransactionClient, employeeId: string): Promise<void> => {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Employee" WHERE "id" = ${employeeId} FOR SHARE`;
  if (rows.length === 0) throw notFound("Employee");
};

const countActiveInYear = (db: Pick<HolidayDb, "employeeOptionalHoliday">, employeeId: string, year: number) =>
  db.employeeOptionalHoliday.count({
    where: { employeeId, status: "active", date: { gte: dateOfIso(yearStart(year)), lte: dateOfIso(yearEnd(year)) } },
  });

// ─── Picking and cancelling (the employee) ───────────────────────────────────────────────────────

export const pickOptionalHoliday = async (ctx: EmployeeSelfContext, holidayId: string): Promise<OptionalPickView> => {
  try {
    return await tenantTransaction(async (tx) => {
      await shareEmployee(tx, ctx.employeeId);
      await lockHolidayConfig(tx, ctx.tenantId, "shared");

      const holiday = await tx.holiday.findUnique({
        where: { id: holidayId },
        select: { id: true, calendarId: true, date: true, name: true, kind: true, calendar: { select: { status: true, optionalAllowance: true, year: true } } },
      });
      // A draft calendar is invisible to employees: the same answer as another tenant's id.
      if (!holiday || holiday.calendar.status !== "published") throw notFound();
      const date = isoDateOf(holiday.date);
      if (holiday.kind !== "optional") throw invalid(`${holiday.name} is a mandatory holiday; it is a holiday for everyone without picking it`, "holidayId");

      const today = await tenantToday(tx, ctx.tenantId);
      if (date <= today) throw invalid("An optional holiday can be picked only before its date", "holidayId");

      const placement = await loadPlacement(tx, ctx.employeeId);
      const on = placementOn(placement, date);
      if (on.status !== EmployeeStatus.Active) throw invalid(`You are not employed on ${formatDay(date)}`, "holidayId");
      const calendar = calendarOn(await loadActiveAssignments(tx, on.branchId ? [on.branchId] : [], date, date), on.branchId, date);
      if (calendar?.calendarId !== holiday.calendarId) {
        throw invalid(`${holiday.name} is not in the holiday calendar that applies to you on ${formatDay(date)}`, "holidayId");
      }
      const eligibility = await optionalEligibilityOn(tx, ctx.tenantId, on, date);
      if (!eligibility.eligible) throw new AppError(403, "FORBIDDEN", `You are not eligible to pick optional holidays on ${formatDay(date)}`);

      const allowance = holiday.calendar.optionalAllowance;
      const year = yearOf(date);
      if (allowance === 0) throw conflict(`Your holiday calendar for ${year} has no optional holidays to pick`, "holidayId", { allowance, used: 0 });

      await lockEmployeeYear(tx, ctx.tenantId, ctx.employeeId, year);
      const sameDay = await tx.employeeOptionalHoliday.findFirst({ where: { employeeId: ctx.employeeId, status: "active", date: holiday.date }, select: { holidayName: true } });
      if (sameDay) throw conflict(`You have already picked ${sameDay.holidayName} on ${formatDay(date)}`, "holidayId");
      const used = await countActiveInYear(tx, ctx.employeeId, year);
      if (used >= allowance) {
        throw conflict(`You have used all ${allowance} optional holiday${allowance === 1 ? "" : "s"} allowed for ${year}`, "holidayId", { allowance, used });
      }
      await assertNoLockedPeriod(tx, ctx.tenantId, [on.legalEntityId], date, date, "Picking this holiday", "holidayId");

      const created = await tx.employeeOptionalHoliday.create({
        data: {
          tenantId: ctx.tenantId,
          employeeId: ctx.employeeId,
          holidayId: holiday.id,
          holidayName: holiday.name,
          calendarId: holiday.calendarId,
          date: holiday.date,
          pickedBy: ctx.actorUserId,
        },
      });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "holiday.optional.picked",
        recordType: "EmployeeOptionalHoliday",
        recordId: created.id,
        diff: {
          employeeId: { from: null, to: ctx.employeeId },
          holiday: { from: null, to: holiday.name },
          date: { from: null, to: date },
          used: { from: used, to: used + 1 },
          allowance: { from: null, to: allowance },
        },
      });
      await publishHolidayChanged(tx, ctx.tenantId, {
        calendarId: holiday.calendarId,
        changeType: "optional_picked",
        dates: [date],
        from: date,
        to: date,
        branchIds: [],
        employeeIds: [ctx.employeeId],
      });
      return toView(created);
    });
  } catch (err) {
    if (isDuplicateActivePick(err)) throw conflict("You have already picked an optional holiday on that date", "holidayId");
    throw err;
  }
};

export const cancelOptionalHoliday = async (ctx: EmployeeSelfContext, pickId: string): Promise<OptionalPickView> =>
  tenantTransaction(async (tx) => {
    await shareEmployee(tx, ctx.employeeId);
    await lockHolidayConfig(tx, ctx.tenantId, "shared");
    const pick = await tx.employeeOptionalHoliday.findUnique({ where: { id: pickId } });
    // Another employee's pick is not theirs to see: 404, like another tenant's.
    if (!pick || pick.employeeId !== ctx.employeeId) throw notFound("Optional holiday pick");
    const date = isoDateOf(pick.date);
    await lockEmployeeYear(tx, ctx.tenantId, ctx.employeeId, yearOf(date));
    if (pick.status !== "active") throw conflict("This pick is no longer active");
    const today = await tenantToday(tx, ctx.tenantId);
    if (date <= today) throw invalid("A picked holiday can be cancelled only before its date");

    const on = placementOn(await loadPlacement(tx, ctx.employeeId), date);
    await assertNoLockedPeriod(tx, ctx.tenantId, [on.legalEntityId], date, date, "Cancelling this holiday");

    const cancelledAt = new Date();
    const updated = await tx.employeeOptionalHoliday.updateMany({
      where: { id: pickId, status: "active" },
      data: { status: "cancelled", cancelledAt, cancelledBy: ctx.actorUserId },
    });
    if (updated.count !== 1) throw conflict("This pick is no longer active");
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "holiday.optional.cancelled",
      recordType: "EmployeeOptionalHoliday",
      recordId: pickId,
      diff: { status: { from: "active", to: "cancelled" }, holiday: { from: pick.holidayName, to: pick.holidayName }, date: { from: date, to: date } },
    });
    await publishHolidayChanged(tx, ctx.tenantId, {
      calendarId: pick.calendarId,
      changeType: "optional_cancelled",
      dates: [date],
      from: date,
      to: date,
      branchIds: [],
      employeeIds: [ctx.employeeId],
    });
    return toView({ ...pick, status: "cancelled", cancelledAt, cancelReason: null });
  });

// ─── Entitlement ─────────────────────────────────────────────────────────────────────────────────

export type OptionalEntitlement = {
  year: number;
  /** The day the allowance and eligibility were read for: today, clamped into the year. */
  asOf: string;
  calendarId: string | null;
  allowance: number;
  eligible: boolean;
  consumed: number;
  reserved: number;
  /** `max(0, allowance − consumed − reserved)` as of `asOf`; 0 when not eligible. Never negative. */
  remaining: number;
  /**
   * True when the employee's placement or calendar changes later in the year: a pick on such a date is checked against
   * the calendar and eligibility of THAT date, so `remaining` is the answer for `asOf`, not a promise for every date.
   */
  dateSpecific: boolean;
};

/** The year's optional-holiday position for an employee of the current tenant (another tenant's id → 404). */
export const getOptionalEntitlement = async (employeeId: string, year: number, db: HolidayDb = tenantPrisma): Promise<OptionalEntitlement> => {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw invalid("Choose a year between 2000 and 2100", "year");
  const placement = await loadPlacement(db, employeeId);
  const today = await tenantToday(db, placement.tenantId);
  const from = yearStart(year);
  const to = yearEnd(year);
  const asOf = today < from ? from : today > to ? to : today;

  const on = placementOn(placement, asOf);
  const assignments = await loadActiveAssignments(db, null, from, to);
  const calendar = calendarOn(assignments, on.branchId, asOf);
  const calendarRow = calendar ? await db.holidayCalendar.findUnique({ where: { id: calendar.calendarId }, select: { optionalAllowance: true } }) : null;
  const allowance = calendarRow?.optionalAllowance ?? 0;
  const eligible = on.status === EmployeeStatus.Active && (await optionalEligibilityOn(db, placement.tenantId, on, asOf)).eligible;

  const picks = await db.employeeOptionalHoliday.findMany({
    where: { employeeId, status: "active", date: { gte: dateOfIso(from), lte: dateOfIso(to) } },
    select: { date: true },
  });
  const consumed = picks.filter((p) => isoDateOf(p.date) <= today).length;
  const reserved = picks.length - consumed;

  const laterDays = placement.events.some((e) => e.effectiveDate > asOf && e.effectiveDate <= to);
  const calendarChanges = assignments.some((a) => (a.branchId === on.branchId || a.branchId === null) && a.from > asOf && a.from <= to);
  const coverEnds = calendar !== null && assignments.some((a) => a.calendarId === calendar.calendarId && a.branchId === (calendar.source === "branch" ? on.branchId : null) && a.from <= asOf && a.to < to);

  return {
    year,
    asOf,
    calendarId: calendar?.calendarId ?? null,
    allowance,
    eligible,
    consumed,
    reserved,
    remaining: eligible ? Math.max(0, allowance - consumed - reserved) : 0,
    dateSpecific: laterDays || calendarChanges || coverEnds,
  };
};

/** An employee's picks in a year (every status, newest first), for their own history. */
export const listOptionalPicks = async (employeeId: string, year: number, db: HolidayDb = tenantPrisma): Promise<OptionalPickView[]> => {
  await loadPlacement(db, employeeId);
  const rows = await db.employeeOptionalHoliday.findMany({
    where: { employeeId, date: { gte: dateOfIso(yearStart(year)), lte: dateOfIso(yearEnd(year)) } },
    orderBy: [{ date: "asc" }, { pickedAt: "desc" }],
  });
  return rows.map(toView);
};

// ─── Keeping future picks valid ──────────────────────────────────────────────────────────────────

export type PickViolation = { pickId: string; employeeId: string; date: string; holidayName: string; calendarId: string; reason: string };

/**
 * Every ACTIVE pick dated after today (for these employees, or everyone) that would not be allowed if it were made now:
 * its holiday gone, moved or no longer optional; its calendar no longer the one applying to the employee on its date;
 * the employee not active or not eligible on its date; or, taking a year's picks in date order after the consumed
 * ones, more picks than the allowance of the calendar applying on the date. Consumed picks (today or earlier) are never
 * listed. Deterministic: the same state gives the same list. Run inside the transaction that made the change.
 */
export const findInvalidFuturePicks = async (
  tx: TenantTransactionClient,
  tenantId: string,
  filter: { employeeIds?: readonly string[] } = {},
): Promise<PickViolation[]> => {
  const today = await tenantToday(tx, tenantId);
  const picks = await tx.employeeOptionalHoliday.findMany({
    where: { status: "active", date: { gt: dateOfIso(today) }, ...(filter.employeeIds ? { employeeId: { in: [...filter.employeeIds] } } : {}) },
    orderBy: [{ employeeId: "asc" }, { date: "asc" }, { id: "asc" }],
  });
  if (picks.length === 0) return [];

  const dates = picks.map((p) => isoDateOf(p.date)).sort();
  const [holidays, calendars, assignments] = await Promise.all([
    tx.holiday.findMany({ where: { id: { in: [...new Set(picks.map((p) => p.holidayId))] } }, select: { id: true, calendarId: true, date: true, kind: true } }),
    tx.holidayCalendar.findMany({ where: { id: { in: [...new Set(picks.map((p) => p.calendarId))] } }, select: { id: true, status: true, optionalAllowance: true } }),
    loadActiveAssignments(tx, null, dates[0]!, dates.at(-1)!),
  ]);
  const holidayById = new Map(holidays.map((h) => [h.id, h]));
  const calendarById = new Map(calendars.map((c) => [c.id, c]));

  const employeeIds = [...new Set(picks.map((p) => p.employeeId))];
  const firstYear = yearOf(dates[0]!);
  const consumedRows = await tx.employeeOptionalHoliday.findMany({
    where: { employeeId: { in: employeeIds }, status: "active", date: { gte: dateOfIso(yearStart(firstYear)), lte: dateOfIso(today) } },
    select: { employeeId: true, date: true },
  });
  const used = new Map<string, number>();
  for (const row of consumedRows) {
    const key = `${row.employeeId}|${yearOf(isoDateOf(row.date))}`;
    used.set(key, (used.get(key) ?? 0) + 1);
  }

  // Every affected employee's history in two queries, and each (entity, branch, date) policy once: a fixed number of
  // queries however many picks there are, which matters because this runs under the tenant's exclusive config lock.
  const placements = await loadPlacements(tx, employeeIds);
  const eligibleOn = eligibilityResolver(tx, tenantId);
  const violations: PickViolation[] = [];
  for (const pick of picks) {
    const placement = placements.get(pick.employeeId);
    if (!placement) continue; // another tenant's row cannot reach here: the scoped client found the pick
    const date = isoDateOf(pick.date);
    const fail = (reason: string) =>
      violations.push({ pickId: pick.id, employeeId: pick.employeeId, date, holidayName: pick.holidayName, calendarId: pick.calendarId, reason });

    const holiday = holidayById.get(pick.holidayId);
    const calendar = calendarById.get(pick.calendarId);
    if (!holiday || holiday.calendarId !== pick.calendarId || isoDateOf(holiday.date) !== date || !calendar || calendar.status !== "published") {
      fail("The holiday was removed or moved");
      continue;
    }
    if (holiday.kind !== "optional") {
      fail("It is now a mandatory holiday for everyone");
      continue;
    }
    const on = placementOn(placement, date);
    if (on.status !== EmployeeStatus.Active) {
      fail(`Not employed on ${formatDay(date)}`);
      continue;
    }
    if (calendarOn(assignments, on.branchId, date)?.calendarId !== pick.calendarId) {
      fail(`A different holiday calendar applies on ${formatDay(date)}`);
      continue;
    }
    if (!(await eligibleOn(on, date))) {
      fail(`Not eligible for optional holidays on ${formatDay(date)}`);
      continue;
    }
    const key = `${pick.employeeId}|${yearOf(date)}`;
    const count = used.get(key) ?? 0;
    if (count + 1 > calendar.optionalAllowance) {
      fail(`Over the ${yearOf(date)} allowance of ${calendar.optionalAllowance}`);
      continue;
    }
    used.set(key, count + 1);
  }
  return violations;
};

/** Refuses an HR change that would leave future picks invalid, listing them so HR can revoke them first. */
export const refuseIfPicksInvalidated = async (tx: TenantTransactionClient, tenantId: string, what: string): Promise<void> => {
  const violations = await findInvalidFuturePicks(tx, tenantId);
  if (violations.length === 0) return;
  const employees = new Set(violations.map((v) => v.employeeId)).size;
  throw conflict(
    `${what} would make ${violations.length} future optional-holiday pick${violations.length === 1 ? "" : "s"} of ${employees} employee${employees === 1 ? "" : "s"} invalid. Revoke those picks first.`,
    undefined,
    { picks: violations.slice(0, 50) },
  );
};

/**
 * Revokes these picks (still active, dated after today), each with its reason: audited one by one, the employee
 * notified, one `holiday.changed` for them all. Inside the caller's transaction.
 */
export const revokePicks = async (tx: TenantTransactionClient, ctx: { tenantId: string; actorUserId: string }, violations: readonly PickViolation[]): Promise<number> => {
  if (violations.length === 0) return 0;
  const now = new Date();
  const revoked: PickViolation[] = [];
  for (const v of violations) {
    const updated = await tx.employeeOptionalHoliday.updateMany({
      // Callers pass only picks dated after today (`findInvalidFuturePicks`, `revokeOptionalPick` check it).
      where: { id: v.pickId, status: "active" },
      data: { status: "revoked", cancelledAt: now, cancelledBy: ctx.actorUserId, cancelReason: v.reason },
    });
    if (updated.count !== 1) continue;
    revoked.push(v);
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "holiday.optional.revoked",
      recordType: "EmployeeOptionalHoliday",
      recordId: v.pickId,
      diff: {
        status: { from: "active", to: "revoked" },
        employeeId: { from: v.employeeId, to: v.employeeId },
        holiday: { from: v.holidayName, to: v.holidayName },
        date: { from: v.date, to: v.date },
      },
      reason: v.reason,
    });
    const users = await tx.user.findMany({ where: { employeeId: v.employeeId }, select: { id: true } });
    await notify(tx, {
      tenantId: ctx.tenantId,
      type: HOLIDAY_PICK_REVOKED_NOTICE,
      recipients: users.map((u) => u.id),
      data: { holidayName: v.holidayName, holidayDate: formatDay(v.date), reason: v.reason },
      link: "/ess",
    });
  }
  if (revoked.length > 0) {
    const dates = revoked.map((v) => v.date).sort();
    await publishHolidayChanged(tx, ctx.tenantId, {
      calendarId: null,
      changeType: "optional_revoked",
      dates,
      from: dates[0]!,
      to: dates.at(-1)!,
      branchIds: [],
      employeeIds: revoked.map((v) => v.employeeId),
    });
  }
  return revoked.length;
};

/**
 * After an employment event (transfer, department or designation change, exit…) for one employee: their future picks
 * that no longer hold are revoked with the reason. Called by spec 35's writer inside its transaction (which already
 * holds the employee row), so the event and the revocations commit together.
 */
export const revalidatePicksAfterEmploymentChange = async (
  tx: TenantTransactionClient,
  ctx: { tenantId: string; actorUserId: string },
  employeeId: string,
): Promise<number> => {
  await lockHolidayConfig(tx, ctx.tenantId, "shared");
  return revokePicks(tx, ctx, await findInvalidFuturePicks(tx, ctx.tenantId, { employeeIds: [employeeId] }));
};

/** HR revokes one future pick with a reason (`holiday:manage`) — the explicit way to clear a conflicting reservation. */
export const revokeOptionalPick = async (ctx: HolidayAdminContext, pickId: string, reason: string): Promise<OptionalPickView> => {
  assertHolidayManager(ctx.access);
  const why = reason.trim();
  if (why.length === 0) throw invalid("Give a reason the employee will see", "reason");
  return tenantTransaction(async (tx) => {
    await lockHolidayConfig(tx, ctx.tenantId, "exclusive");
    const pick = await tx.employeeOptionalHoliday.findUnique({ where: { id: pickId } });
    if (!pick) throw notFound("Optional holiday pick");
    if (pick.status !== "active") throw conflict("This pick is no longer active");
    const date = isoDateOf(pick.date);
    if (date <= (await tenantToday(tx, ctx.tenantId))) throw conflict("A holiday already taken (today or earlier) cannot be revoked");
    const on = placementOn(await loadPlacement(tx, pick.employeeId), date);
    await assertNoLockedPeriod(tx, ctx.tenantId, [on.legalEntityId], date, date, "Revoking this pick");
    await revokePicks(tx, ctx, [{ pickId, employeeId: pick.employeeId, date, holidayName: pick.holidayName, calendarId: pick.calendarId, reason: why }]);
    const after = await tx.employeeOptionalHoliday.findUniqueOrThrow({ where: { id: pickId } });
    return toView(after);
  });
};

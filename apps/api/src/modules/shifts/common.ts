// Shared pieces of the shift master, rotations, assignments and roster services (spec 49): the request context, the audit
// diff, the tenant's "today" (every decision about past and future days uses the tenant's zone, or the branch's for
// attendance dates), and the locked-period refusal (spec 33 / 56, PLT-007) that names the period.
import type { Access } from "../../lib/access/rbac.js";
import { AppError } from "../../lib/errors.js";
import { dateOfIso, todayInTimeZone } from "../../lib/dates.js";
import { findLockOverlapping, holdAttendanceEntityLocks, type LockedPeriod } from "../../lib/policy/period-lock.js";
import type { AuditDiff } from "../../lib/audit.js";
import type { TenantTransactionClient } from "../../lib/tenant-scope.js";
import { policyScopeFor } from "../employee-groups/service.js";

export type ShiftContext = { tenantId: string; actorUserId: string; access: Access };

/** The open end of a period: a date no real schedule reaches. */
export const OPEN_END = "9999-12-31";

/** Lowest date a shift or schedule may start from (a sanity bound, not a business rule). */
export const EARLIEST_DATE = "2000-01-01";

/** All historical legal entities an employee occupied in an effective-date range. */
export async function entitiesForEmployeeRange(tx: TenantTransactionClient, employeeId: string, from: string, to: string): Promise<string[]> {
  const events = await tx.employmentEvent.findMany({ where: { employeeId, effectiveDate: { gt: dateOfIso(from), lte: dateOfIso(to) } },
    select: { effectiveDate: true } });
  const dates = [...new Set([from, ...events.map((event) => event.effectiveDate.toISOString().slice(0, 10))])];
  return [...new Set(await Promise.all(dates.map(async (date) => (await policyScopeFor(employeeId, date, tx)).entityId)))];
}

export const isoOf = (value: Date | null | undefined): string | null => (value ? value.toISOString().slice(0, 10) : null);

/** A `YYYY-MM-DD` day as a readable date for a message: "1 Dec 2026". */
export const formatDay = (isoDate: string): string =>
  dateOfIso(isoDate).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Today in the tenant's zone. Every "past or future" decision in this module uses it. */
export const tenantToday = async (db: Pick<TenantTransactionClient, "tenant">, tenantId: string, now: Date = new Date()): Promise<string> => {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  return todayInTimeZone(tenant?.timezone ?? "UTC", now);
};

/** Builds an audit diff from a before and after picture of the fields that changed. Protected fields never appear here. */
export const diffFields = (before: Record<string, unknown>, after: Record<string, unknown>): AuditDiff => {
  const diff: AuditDiff = {};
  for (const key of Object.keys({ ...before, ...after })) {
    const from = (before[key] ?? null) as AuditDiff[string]["from"];
    const to = (after[key] ?? null) as AuditDiff[string]["to"];
    if (JSON.stringify(from) !== JSON.stringify(to)) diff[key] = { from, to };
  }
  return diff;
};

/** A diff for a row that was created: every field goes from nothing to its value. */
export const createdDiff = (values: Record<string, unknown>): AuditDiff =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined).map(([key, value]) => [key, { from: null, to: (value ?? null) as AuditDiff[string]["to"] }]));

/**
 * Refuses a change that would touch a closed attendance period (spec 33 PLT-007, spec 56) for any of `entityIds`
 * (null = every entity), naming the period. Used with `from`..`to` = the dates the change reaches.
 */
export const assertNotLocked = async (
  db: Pick<TenantTransactionClient, "periodLock" | "$queryRaw">,
  tenantId: string,
  entityIds: readonly string[] | null,
  from: string,
  to: string,
  what: string,
  field?: string,
): Promise<void> => {
  if (entityIds !== null && entityIds.length === 0) return;
  await holdAttendanceEntityLocks(db, tenantId, entityIds);
  const lock: LockedPeriod | null = await findLockOverlapping(tenantId, entityIds, from, to, db);
  if (!lock) return;
  // An open-ended change (a new version or default) reads "on or after <date>", never "… – 31 Dec 9999".
  const when = from === to ? `on ${formatDay(from)}` : to === OPEN_END ? `on or after ${formatDay(from)}` : `on ${formatDay(from)} – ${formatDay(to)}`;
  throw new AppError(
    409,
    "CONFLICT",
    `${what} ${when} would change the ${lock.kind} period ${formatDay(lock.periodStart)} – ${formatDay(lock.periodEnd)}, which is locked. Reopen the period first, or choose a date after it.`,
    field,
    { lockedPeriod: lock },
  );
};

/** A Prisma unique-constraint failure (P2002), by the fields it names. */
export const isUniqueViolation = (err: unknown): boolean =>
  typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";

/** An exclusion-constraint failure (23P01 in Postgres): two periods overlap. Surfaced by the database, never by a guess. */
export const isExclusionViolation = (err: unknown): boolean => {
  if (typeof err !== "object" || err === null) return false;
  const message = (err as { message?: unknown }).message;
  const code = (err as { code?: unknown }).code;
  return code === "23P01" || (typeof message === "string" && message.includes("conflicting key value violates exclusion constraint"));
};

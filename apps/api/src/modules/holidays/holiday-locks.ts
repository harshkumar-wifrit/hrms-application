// Concurrency and closed periods for holiday calendars (spec 48, PLT-007).
//
// Transaction-scoped advisory locks, released at commit or rollback (no distributed locking):
//   * `holiday-config:<tenant>` — taken EXCLUSIVE by every HR change to calendars, holidays, assignments, the
//     revocation of a pick and an eligibility publish; SHARED by an employee's pick or cancellation and by the
//     revalidation that follows an employment event. So a pick never interleaves with a change to what it depends on
//     (kind, allowance, assignment, publication, eligibility), while picks by different employees stay concurrent.
//   * `holiday-pick:<tenant>:<employee>:<year>` — EXCLUSIVE around a pick or cancellation: the count of a year's picks
//     and the insert happen with no other pick of that employee and year in between (no count-then-insert race).
// Order, always: the employee row (picks take FOR SHARE, employment events FOR NO KEY UPDATE), then the config lock,
// then the employee-year lock. HR changes take only the config lock. With that order a pick, a transfer and an HR
// change waiting on one another can never form a cycle.
import { AppError } from "../../lib/errors.js";
import { findLockOverlapping, holdAttendanceEntityLocks, type LockedPeriod } from "../../lib/policy/period-lock.js";
import type { TenantTransactionClient } from "../../lib/tenant-scope.js";
import { formatDay } from "./holiday-dates.js";

type Tx = Pick<TenantTransactionClient, "$executeRaw" | "$queryRaw" | "periodLock">;

export const lockHolidayConfig = async (tx: Tx, tenantId: string, mode: "exclusive" | "shared"): Promise<void> => {
  const key = `holiday-config:${tenantId}`;
  if (mode === "exclusive") await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  else await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`;
};

export const lockEmployeeYear = async (tx: Tx, tenantId: string, employeeId: string, year: number): Promise<void> => {
  const key = `holiday-pick:${tenantId}:${employeeId}:${year}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
};

export const describeLockedPeriod = (lock: LockedPeriod): string =>
  `the ${lock.kind} period ${formatDay(lock.periodStart)} – ${formatDay(lock.periodEnd)}`;

/**
 * Refuses a change that touches `from`..`to` while a closed period overlaps it (PLT-007), naming the period.
 * `entityIds` = the legal entities whose employees the change reaches; null = every entity (a company default).
 */
export const assertNoLockedPeriod = async (
  tx: Tx,
  tenantId: string,
  entityIds: readonly string[] | null,
  from: string,
  to: string,
  what: string,
  field?: string,
): Promise<void> => {
  if (entityIds !== null && entityIds.length === 0) return;
  await holdAttendanceEntityLocks(tx, tenantId, entityIds);
  const lock = await findLockOverlapping(tenantId, entityIds, from, to, tx);
  if (!lock) return;
  const when = from === to ? formatDay(from) : `${formatDay(from)} – ${formatDay(to)}`;
  throw new AppError(
    409,
    "CONFLICT",
    `${what} on ${when} would change ${describeLockedPeriod(lock)}, which is locked. Reopen the period first, or choose an open date.`,
    field,
    { lockedPeriod: lock },
  );
};

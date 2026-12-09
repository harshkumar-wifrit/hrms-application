// Closed periods are immutable (spec 33, PLT-007): once attendance or payroll for a period is locked, no policy
// change may take effect inside it or reach back over it. Attendance (Phase 2) and payroll (Phase 3) write
// `PeriodLock` rows; this is the shared reader, so every feature asks the same question the same way.
import { Prisma } from "../../generated/prisma/client.js";
import { dateOfIso, isoDateOf } from "../dates.js";
import { tenantPrisma, type TenantTransactionClient } from "../tenant-scope.js";

export type PeriodLockKindValue = "attendance" | "payroll";

type LockReader = {
  periodLock: { findFirst: (args: Prisma.PeriodLockFindFirstArgs) => PromiseLike<Prisma.PeriodLockModel | null> };
};

export type LockedPeriod = {
  kind: PeriodLockKindValue;
  legalEntityId: string | null;
  periodStart: string;
  periodEnd: string;
};

/** Serialize an attendance-affecting mutation with creation or reopening of an entity's period lock. */
export async function holdAttendanceEntityLocks(db: Pick<TenantTransactionClient, "$queryRaw">, tenantId: string,
  entityIds: readonly string[] | null, mode: "SHARE" | "UPDATE" = "SHARE") {
  if (entityIds !== null && entityIds.length === 0) return;
  if (entityIds === null) {
    if (mode === "UPDATE") await db.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "tenantId" = ${tenantId} ORDER BY "id" FOR UPDATE`;
    else await db.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "tenantId" = ${tenantId} ORDER BY "id" FOR SHARE`;
  } else {
    const ids = [...new Set(entityIds)].sort();
    if (mode === "UPDATE") await db.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "tenantId" = ${tenantId} AND "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`;
    else await db.$queryRaw`SELECT "id" FROM "LegalEntity" WHERE "tenantId" = ${tenantId} AND "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR SHARE`;
  }
}

const toLockedPeriod = (row: Prisma.PeriodLockModel): LockedPeriod => ({
  kind: row.kind,
  legalEntityId: row.legalEntityId,
  periodStart: isoDateOf(row.periodStart),
  periodEnd: isoDateOf(row.periodEnd),
});

/** A lock applies to one legal entity, or to every entity when `legalEntityId` is null. A reopened lock protects nothing. */
const appliesTo = (entityId: string | null): Prisma.PeriodLockWhereInput =>
  entityId ? { OR: [{ legalEntityId: null }, { legalEntityId: entityId }] } : {};

/**
 * Is `date` (`YYYY-MM-DD`) inside a locked period of this kind? With no `entityId`, a lock on any entity counts —
 * the conservative answer for something that is not about one entity.
 */
export const isDateLocked = async (
  tenantId: string,
  entityId: string | null,
  kind: PeriodLockKindValue,
  date: string,
  db: LockReader = tenantPrisma,
): Promise<boolean> => {
  const when = dateOfIso(date);
  const lock = await db.periodLock.findFirst({
    where: { tenantId, kind, reopenedAt: null, periodStart: { lte: when }, periodEnd: { gte: when }, ...appliesTo(entityId) },
    select: { id: true },
  });
  return lock !== null;
};

/**
 * The latest closed period (either kind) that a change taking effect on `from` would touch: one that contains
 * `from` or ends after it. Because a policy change applies from its effective date onward, any lock that has not
 * ended before that date is a period the change would alter. `entityId` null = every entity.
 */
export const findLockBlockingChange = async (
  tenantId: string,
  entityId: string | null,
  from: string,
  db: LockReader = tenantPrisma,
): Promise<LockedPeriod | null> => {
  const lock = await db.periodLock.findFirst({
    where: { tenantId, reopenedAt: null, periodEnd: { gte: dateOfIso(from) }, ...appliesTo(entityId) },
    orderBy: { periodEnd: "desc" },
  });
  return lock ? toLockedPeriod(lock) : null;
};

/**
 * The closed period (either kind) that contains `date` for any of `entityIds` — or for every entity, a lock with no
 * entity. What an effective-dated employment change asks (spec 35, PRD §6.5): a transfer is about two entities, the one
 * the employee leaves and the one they join, and a lock on either covers it.
 */
export const findLockContaining = async (
  tenantId: string,
  entityIds: readonly string[],
  date: string,
  db: LockReader = tenantPrisma,
): Promise<LockedPeriod | null> => {
  const when = dateOfIso(date);
  const lock = await db.periodLock.findFirst({
    where: {
      tenantId,
      reopenedAt: null,
      periodStart: { lte: when },
      periodEnd: { gte: when },
      OR: [{ legalEntityId: null }, { legalEntityId: { in: [...entityIds] } }],
    },
    orderBy: { periodEnd: "desc" },
  });
  return lock ? toLockedPeriod(lock) : null;
};

/**
 * The latest closed period (either kind) that overlaps `from`..`to` (inclusive, `YYYY-MM-DD`) for any of `entityIds`,
 * or for every entity (a lock with no entity). `entityIds` null = a change that is not about particular entities (a
 * company-wide holiday calendar), so a lock on any entity counts. What a change to a range of days asks (spec 48:
 * holiday calendars, their assignments and picks), and only about the days it really changes.
 */
export const findLockOverlapping = async (
  tenantId: string,
  entityIds: readonly string[] | null,
  from: string,
  to: string,
  db: LockReader = tenantPrisma,
): Promise<LockedPeriod | null> => {
  const lock = await db.periodLock.findFirst({
    where: {
      tenantId,
      reopenedAt: null,
      periodStart: { lte: dateOfIso(to) },
      periodEnd: { gte: dateOfIso(from) },
      ...(entityIds === null ? {} : { OR: [{ legalEntityId: null }, { legalEntityId: { in: [...entityIds] } }] }),
    },
    orderBy: { periodEnd: "desc" },
  });
  return lock ? toLockedPeriod(lock) : null;
};

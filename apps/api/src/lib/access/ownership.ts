// Organization ownership (decision OWN-1). The company's initial Super Admin is its owner: `Tenant.ownerUserId`. The owner
// is a login, not an employee, and ownership is NOT a role — the `super_admin` role can be given to others (who are then
// ordinary, revocable Super Admins), and no role edit, revoke or individual override changes who owns the company.
//
// This file is the one place the rest of the code asks about ownership:
//
//   - `isOrganizationOwner` — read by `loadAccess` on every request, so the owner's authority (`buildAccess(owner: true)`)
//     and their exclusion from personal self-service (`access.employeeId = null`) come from the same live read;
//   - `assertNotOwnerAccount` — the target-protection rule: only the owner changes the owner's login (roles, overrides,
//     status, sessions, second factor). Role permissions, `all` scope, copies of Super Admin, several roles at once and
//     individual Allows never reach it;
//   - `outsideWorkforceIds` / `workforceWhere` / `assertInWorkforce` — the employee record an older tenant created for its
//     owner (`Tenant.legacyOwnerEmployeeId`) is kept for history but is not part of the workforce: lists, counts,
//     pickers, rosters, bulk runs and every by-id HR action leave it out. New tenants have none.
//
// Every read goes through the caller's tenant client, so row-level security limits `Tenant` to the caller's own company:
// an owner of company A is nobody in company B. The ownership columns can only be changed by platform code (a database
// trigger refuses the runtime tenant role), so no tenant API can make itself the owner.
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../errors.js";
import { getTenantContext, type TenantTransactionClient } from "../tenant-scope.js";

/** Reads the caller's own tenant row (row-level security shows a tenant client no other). */
export type OwnershipReader = Pick<TenantTransactionClient, "tenant">;

/**
 * Whether this login owns the company the caller is acting in. Filtered by the request's tenant as well as by row-level
 * security (`Tenant` is not a query-rewritten model, so the tenant id is named here: two walls, as everywhere else).
 */
export const isOrganizationOwner = async (db: OwnershipReader, userId: string): Promise<boolean> => {
  const tenantId = getTenantContext()?.tenantId;
  return (await db.tenant.findFirst({ where: { ownerUserId: userId, ...(tenantId ? { id: tenantId } : {}) }, select: { id: true } })) !== null;
};

/** The owner's user id in the current tenant, or null when none is recorded (a tenant created before OWN-1 left for review). */
export const ownerUserIdOf = async (db: OwnershipReader, tenantId: string): Promise<string | null> =>
  (await db.tenant.findUnique({ where: { id: tenantId }, select: { ownerUserId: true } }))?.ownerUserId ?? null;

export const OWNER_ACCOUNT_MESSAGE = "Only the organization owner can change the owner's account.";

/**
 * Refuses (403) unless the actor IS the owner when the target login is the owner. No permission — not `role:assign` or
 * `role:manage`, not `settings:manage`, not a copy of Super Admin, not an individual Allow — lets anyone else change the
 * owner's roles, overrides, status, sessions or second factor. Nothing is written when it refuses.
 */
export const assertNotOwnerAccount = async (db: OwnershipReader, actorUserId: string, targetUserId: string): Promise<void> => {
  if (actorUserId === targetUserId) return;
  if (await isOrganizationOwner(db, targetUserId)) throw new AppError(403, "FORBIDDEN", OWNER_ACCOUNT_MESSAGE);
};

/** Display twin of `assertNotOwnerAccount`: may the viewer change this login? */
export const mayChangeOwnerAccount = async (db: OwnershipReader, actorUserId: string, targetUserId: string): Promise<boolean> =>
  actorUserId === targetUserId || !(await isOrganizationOwner(db, targetUserId));

const currentTenantId = (): string => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("Workforce exclusions need a tenant context");
  return tenantId;
};

/**
 * Employee records that are NOT part of the workforce: the record an older tenant created for its owner. Kept, never
 * deleted (its history and foreign keys stay), never marked exited (the owner did not leave). Empty for a new tenant.
 */
export const outsideWorkforceIds = async (db: OwnershipReader): Promise<string[]> => {
  const tenant = await db.tenant.findUnique({ where: { id: currentTenantId() }, select: { legacyOwnerEmployeeId: true } });
  return tenant?.legacyOwnerEmployeeId ? [tenant.legacyOwnerEmployeeId] : [];
};

/** A `where` fragment for an employee list, count, picker, roster or bulk run: everyone in the workforce. */
export const workforceWhere = async (db: OwnershipReader): Promise<Prisma.EmployeeWhereInput> => {
  const ids = await outsideWorkforceIds(db);
  return ids.length ? { id: { notIn: ids } } : {};
};

/** Whether this employee record is part of the workforce. */
export const isInWorkforce = async (db: OwnershipReader, employeeId: string): Promise<boolean> =>
  !(await outsideWorkforceIds(db)).includes(employeeId);

/**
 * 404 for an employee record outside the workforce, exactly as for one that does not exist: HR's company-wide reach does
 * not open the owner's legacy record, and the response does not reveal that it is there.
 */
export const assertInWorkforce = async (db: OwnershipReader, employeeId: string): Promise<void> => {
  if (!(await isInWorkforce(db, employeeId))) throw new AppError(404, "NOT_FOUND", "Employee not found");
};

/**
 * Decision OWN-9: an older tenant's three employees may still report to the owner through the legacy owner record. The
 * relationship is kept, but the record is outside the workforce (opening it is a 404), so the reporting manager is shown
 * as the owner — by the owner's current login name, marked `organizationOwner` so the screen offers no profile link.
 * Any other manager is returned unchanged.
 */
export const presentManagerRef = async <T extends { id: string; name: string }>(
  db: OwnershipReader,
  manager: T | null,
): Promise<(T & { organizationOwner?: true }) | null> => {
  if (!manager) return null;
  const tenant = await db.tenant.findUnique({
    where: { id: currentTenantId() },
    select: { legacyOwnerEmployeeId: true, owner: { select: { name: true } } },
  });
  if (!tenant?.legacyOwnerEmployeeId || tenant.legacyOwnerEmployeeId !== manager.id) return manager;
  return { ...manager, name: tenant.owner?.name?.trim() || manager.name, organizationOwner: true };
};

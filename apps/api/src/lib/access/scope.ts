import type { Prisma } from "../../generated/prisma/client.js";
import { dateOfIso, todayInTimeZone } from "../dates.js";
import { AppError } from "../errors.js";
import { resolvedGrant, type Access, type Permission } from "./rbac.js";
import { getTenantContext, tenantPrisma, type TenantTransactionClient } from "../tenant-scope.js";
import { outsideWorkforceIds } from "./ownership.js";

type LineReader = Pick<TenantTransactionClient, "reportingLine" | "tenant">;

/** Today on the tenant's wall clock, as the date a reporting line must cover to be in force. */
const todayFor = async (db: Pick<TenantTransactionClient, "tenant">): Promise<Date> => {
  const tenantId = getTenantContext()?.tenantId;
  const tenant = tenantId ? await db.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } }) : null;
  return dateOfIso(todayInTimeZone(tenant?.timezone ?? "UTC"));
};

/** Primary reporting lines in force on `day` (spec 35). Dotted lines never grant access (decisions-made.md, Spec 35). */
const primaryLinesOn = (day: Date): Prisma.ReportingLineWhereInput => ({
  kind: "primary",
  effectiveFrom: { lte: day },
  OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }],
});

/**
 * Direct + indirect reports of `managerEmployeeId`, walked level by level through the primary reporting lines in force
 * today (spec 35). Must run inside `runWithTenantContext` (any `withTenant`-guarded handler already does) — it queries
 * through `tenantPrisma`, so it is tenant-scoped the same way every other tenant query is.
 *
 * Read fresh on every call, never cached: PRD §7 rule 3 says reporting-chain access follows the live
 * hierarchy and updates when it changes — a manager change dated today moves access on the next request.
 */
export const resolveTeamEmployeeIds = async (managerEmployeeId: string, db: LineReader = tenantPrisma): Promise<string[]> => {
  const today = await todayFor(db);
  // Tracking visited ids guards against a malformed cycle turning this into an infinite loop.
  const visited = new Set([managerEmployeeId]);
  const teamIds: string[] = [];
  let currentLevel = [managerEmployeeId];

  while (currentLevel.length > 0) {
    const lines = await db.reportingLine.findMany({
      where: { managerEmployeeId: { in: currentLevel }, ...primaryLinesOn(today) },
      select: { employeeId: true },
    });

    const newIds = [...new Set(lines.map((line) => line.employeeId))].filter((id) => !visited.has(id));
    newIds.forEach((id) => visited.add(id));
    teamIds.push(...newIds);
    currentLevel = newIds;
  }

  return teamIds;
};

/**
 * The employees `permission` reaches for this user, as ids — or `null` for "everyone in the tenant".
 * The union of every way a role gave it to them: the reporting chain (`team`), each assigned entity,
 * branch or department, and their own record (`self`, only when `includeSelf`). Resolved server-side from
 * the verified session's user, never from anything the client sent.
 *
 * `self` is left out of directory-style reads by default: it means "your own record" (ESS), which is why
 * the `employee` role is refused on the employees directory by its grants rather than by a role check.
 */
export const resolveVisibleEmployeeIds = async (
  access: Access,
  permission: Permission,
  options: { includeSelf?: boolean } = {},
): Promise<string[] | null> => {
  const grant = resolvedGrant(access, permission);
  // Decision OWN-1: the owner's legacy employee record (tenants created before OWN-1) is outside the workforce, so no
  // scope reaches it. Where one exists, `all` becomes the explicit list of everyone else — every caller already handles a
  // list, so lists, rosters, bulk runs and by-id checks all leave it out. A tenant without one keeps `null` (no cost).
  const outside = await outsideWorkforceIds(tenantPrisma);
  if (grant.scope === "all") {
    if (outside.length === 0) return null;
    const rows = await tenantPrisma.employee.findMany({ where: { id: { notIn: outside } }, select: { id: true } });
    return rows.map((row) => row.id);
  }

  const ids = new Set<string>();

  if (grant.team && access.employeeId) {
    for (const id of await resolveTeamEmployeeIds(access.employeeId)) ids.add(id);
  }

  const placement = [
    grant.entityIds.length > 0 ? { legalEntityId: { in: [...grant.entityIds] } } : null,
    grant.branchIds.length > 0 ? { branchId: { in: [...grant.branchIds] } } : null,
    grant.departmentIds.length > 0 ? { departmentId: { in: [...grant.departmentIds] } } : null,
  ].filter((clause) => clause !== null);

  if (placement.length > 0) {
    const rows = await tenantPrisma.employee.findMany({ where: { OR: placement }, select: { id: true } });
    for (const row of rows) ids.add(row.id);
  }

  if (options.includeSelf && grant.self && access.employeeId) ids.add(access.employeeId);

  for (const id of outside) ids.delete(id);
  return [...ids];
};

/** Where a new or edited employee sits, for judging whether a scoped role may place them there. */
export type EmployeePlacement = { id?: string; legalEntityId: string; branchId: string | null; departmentId: string | null };

/**
 * Whether `permission` reaches an employee with this placement — the write-side twin of
 * `resolveVisibleEmployeeIds`. A new employee has no id and no reporting line yet, so `team` can never
 * cover one (it would need them to be placed under the caller first), and `self` never covers anyone else.
 */
export const coversPlacement = (access: Access, permission: Permission, placement: EmployeePlacement, teamIds: readonly string[] = []): boolean => {
  const grant = resolvedGrant(access, permission);
  if (grant.scope === "all") return true;
  if (grant.entityIds.includes(placement.legalEntityId)) return true;
  if (placement.branchId && grant.branchIds.includes(placement.branchId)) return true;
  if (placement.departmentId && grant.departmentIds.includes(placement.departmentId)) return true;
  return Boolean(placement.id && grant.team && teamIds.includes(placement.id));
};

const MAX_CHAIN_HOPS = 100;

/**
 * Whether `permission` reaches one employee, read through the caller's transaction so an employee created in
 * that same transaction is seen. The point-lookup twin of `resolveVisibleEmployeeIds`, for a notice that must
 * only reach someone allowed to see the thing it is about: `team` is answered by walking UP from the employee
 * to see whether the caller is somewhere on their reporting line (bounded, so a malformed cycle ends).
 */
export const canReachEmployee = async (
  tx: Pick<TenantTransactionClient, "employee" | "reportingLine" | "tenant">,
  access: Access,
  permission: Permission,
  employeeId: string,
): Promise<boolean> => {
  const grant = resolvedGrant(access, permission);
  if (grant.scope === "none") return false;
  // Decision OWN-1: the owner's legacy employee record is outside the workforce — no scope, `all` included, reaches it.
  if ((await outsideWorkforceIds(tx)).includes(employeeId)) return false;
  if (grant.scope === "all") return true;
  if (grant.self && access.employeeId === employeeId) return true;

  const employee = await tx.employee.findUnique({
    where: { id: employeeId },
    select: { id: true, legalEntityId: true, branchId: true, departmentId: true },
  });
  if (!employee) return false;
  if (coversPlacement(access, permission, employee)) return true;
  if (!grant.team || !access.employeeId) return false;

  const today = await todayFor(tx);
  const managerOf = async (id: string): Promise<string | null> =>
    (await tx.reportingLine.findFirst({ where: { employeeId: id, ...primaryLinesOn(today) }, select: { managerEmployeeId: true } }))
      ?.managerEmployeeId ?? null;

  let current = await managerOf(employee.id);
  for (let hop = 0; current && hop < MAX_CHAIN_HOPS; hop += 1) {
    if (current === access.employeeId) return true;
    current = await managerOf(current);
  }
  return false;
};

/**
 * The employees directory is for roles whose grant reaches beyond their own record. A grant of `self`
 * alone — the `employee` role's — is a 403, decided by the grant, not by a role name.
 */
export const assertDirectoryAccess = (access: Access, permission: Permission): void => {
  const grant = resolvedGrant(access, permission);
  const reachesOthers =
    grant.scope === "all" || grant.team || grant.entityIds.length > 0 || grant.branchIds.length > 0 || grant.departmentIds.length > 0;
  if (!reachesOthers) throw new AppError(403, "FORBIDDEN", "You do not have permission to perform this action");
};

/**
 * Nobody changes their own official employment record or contract terms, whatever their grant reaches (HR's whole-tenant
 * scope included). The rule belongs to the person, not the role, so other people's records keep following the grant.
 */
export const ownRecordRefusal = (): AppError =>
  new AppError(403, "FORBIDDEN", "You cannot change your own employment record or contract terms. Ask HR.");

export const assertNotOwnRecord = (access: Access, employeeId: string): void => {
  if (access.employeeId === employeeId) throw ownRecordRefusal();
};

import { buildAccess, hasPermission, type Access, type AccessAssignment, type Scope } from "./rbac.js";
import { tenantTransaction, type TenantTransactionClient } from "../tenant-scope.js";

/**
 * Loads a user's roles and grants and folds them into one `Access`. Runs on every tenant request (see
 * `withTenant`), never cached — a role change, a revoke or a deactivated role applies on the very next
 * request, with no re-login. Must run inside a tenant context: the rows come through the tenant client,
 * so another tenant's roles are invisible even to a stray id.
 *
 * Two flat queries, not one nested select: Prisma runs a nested select as one query per relation level, and
 * this is on every request, where each round trip to the database counts. The grants query only returns
 * grants of *active* roles the user holds, so an assignment whose role was deactivated simply has none.
 */
export const loadAccess = async (
  client: Pick<TenantTransactionClient, "userRole" | "roleGrant">,
  user: { id: string; employeeId: string | null },
): Promise<Access> => {
  // In order, not Promise.all: inside a transaction they share one connection and would queue anyway.
  const assignedRows = await client.userRole.findMany({
    where: { userId: user.id },
    select: { roleId: true, scopeEntityId: true, scopeBranchId: true, scopeDepartmentId: true },
  });
  const grantRows = await client.roleGrant.findMany({
    where: { role: { status: "active", userRoles: { some: { userId: user.id } } } },
    select: { roleId: true, permission: true, scope: true },
  });

  const grantsByRole = new Map<string, { permission: string; scope: Scope }[]>();
  for (const grant of grantRows) {
    const list = grantsByRole.get(grant.roleId) ?? [];
    list.push({ permission: grant.permission, scope: grant.scope as Scope });
    grantsByRole.set(grant.roleId, list);
  }

  const assignments: AccessAssignment[] = assignedRows.map((row) => ({
    roleStatus: "active",
    grants: grantsByRole.get(row.roleId) ?? [],
    scopeEntityId: row.scopeEntityId,
    scopeBranchId: row.scopeBranchId,
    scopeDepartmentId: row.scopeDepartmentId,
  }));

  return buildAccess({ userId: user.id, employeeId: user.employeeId, assignments });
};

/** The same, starting from a user id. Needs a tenant context; fails closed (no access) if the user is not in it. */
export const resolveAccess = async (userId: string): Promise<Access> =>
  tenantTransaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, employeeId: true } });
    if (!user) return buildAccess({ userId, employeeId: null, assignments: [] });
    return loadAccess(tx, user);
  });

/** What an actor may do in role administration: give and take roles (`role:assign`), and ones that manage roles (`role:manage`). */
export type RoleAdminAuthority = { canAssignRoles: boolean; canManageRoles: boolean };

/**
 * The actor's role-administration authority, read again through `tx` — call it after `lockRoleAdministration`, so
 * a revoke, role change or disable of the actor that committed while this request waited for the lock is seen
 * (fix 09). The access `withTenant` resolved at the start of the request is not enough on its own: two admins
 * acting on each other at once would otherwise each act on authority the other had just taken away. A login that
 * is no longer active has none.
 */
export const resolveRoleAdminAuthority = async (
  tx: Pick<TenantTransactionClient, "user" | "userRole" | "roleGrant">,
  actorUserId: string,
): Promise<RoleAdminAuthority> => {
  const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { id: true, employeeId: true, status: true } });
  if (!actor || actor.status !== "active") return { canAssignRoles: false, canManageRoles: false };
  const access = await loadAccess(tx, actor);
  return { canAssignRoles: hasPermission(access, "role:assign"), canManageRoles: hasPermission(access, "role:manage") };
};

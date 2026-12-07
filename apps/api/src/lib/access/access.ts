import { buildAccess, hasPermission, type Access, type AccessAssignment, type AccessOverride, type Scope } from "./rbac.js";
import { tenantTransaction, type TenantTransactionClient } from "../tenant-scope.js";
import { isOrganizationOwner } from "./ownership.js";

type AccessReader = Pick<TenantTransactionClient, "userRole" | "roleGrant" | "userPermissionOverride" | "legalEntity" | "branch" | "tenant">;

/** The columns of an active override `buildAccess` needs. */
export const ACCESS_OVERRIDE_SELECT = {
  permission: true,
  effect: true,
  scope: true,
  scopeEntityId: true,
  scopeBranchId: true,
  scopeDepartmentId: true,
} as const;

/** A user's ACTIVE individual overrides (spec 78), read through the caller's client (tenant scope + RLS apply). */
export const loadActiveOverrides = async (client: Pick<TenantTransactionClient, "userPermissionOverride">, userId: string): Promise<AccessOverride[]> => {
  const rows = await client.userPermissionOverride.findMany({ where: { userId, revokedAt: null }, select: ACCESS_OVERRIDE_SELECT });
  return rows.map((row) => ({ ...row, scope: (row.scope as Scope | null) ?? null }));
};

/**
 * Drops every Allow whose legal entity or branch is not active NOW (spec 78 §10 "Allow target inactive"). Effective
 * access is read against the current org structure on every request, so a deactivated place — or a grant that raced a
 * deactivation, or a status changed outside the services — never keeps opening that place's records. Deactivation also
 * ends such rows (org-structure-service), so reactivating the place does not bring them back. Departments have no
 * inactive state (they are deleted, which the override's foreign key refuses). No query unless the user holds such an
 * Allow; then one per kind of target.
 */
const withoutInactiveTargets = async (client: Pick<TenantTransactionClient, "legalEntity" | "branch">, overrides: AccessOverride[]): Promise<AccessOverride[]> => {
  const targets = (scope: "entity" | "branch", pick: (row: AccessOverride) => string | null): string[] => [
    ...new Set(overrides.filter((row) => row.effect === "allow" && row.scope === scope).map(pick).filter((id): id is string => id !== null)),
  ];
  const entityIds = targets("entity", (row) => row.scopeEntityId);
  const branchIds = targets("branch", (row) => row.scopeBranchId);
  if (entityIds.length === 0 && branchIds.length === 0) return overrides;
  // In order, not Promise.all: inside a transaction they share one connection and would queue anyway.
  const activeEntities = entityIds.length ? await client.legalEntity.findMany({ where: { id: { in: entityIds }, status: "active" }, select: { id: true } }) : [];
  const activeBranches = branchIds.length ? await client.branch.findMany({ where: { id: { in: branchIds }, status: "active" }, select: { id: true } }) : [];
  const entities = new Set(activeEntities.map((row) => row.id));
  const branches = new Set(activeBranches.map((row) => row.id));
  return overrides.filter((row) => {
    if (row.effect !== "allow") return true;
    if (row.scope === "entity") return row.scopeEntityId !== null && entities.has(row.scopeEntityId);
    if (row.scope === "branch") return row.scopeBranchId !== null && branches.has(row.scopeBranchId);
    return true;
  });
};

/**
 * Loads a user's roles, grants and individual overrides and folds them into one `Access`. Runs on every tenant request
 * (see `withTenant`), never cached — a role change, a revoke, a deactivated role or an override change applies on the
 * very next request, with no re-login. Must run inside a tenant context: the rows come through the tenant client, so
 * another tenant's roles and overrides are invisible even to a stray id.
 *
 * Three flat queries, not one nested select: Prisma runs a nested select as one query per relation level, and this is
 * on every request, where each round trip to the database counts. The grants query only returns grants of *active*
 * roles the user holds, so an assignment whose role was deactivated simply has none. The overrides query reads the
 * active rows only (a partial unique index covers it); only a user holding an Allow at a legal entity or branch costs
 * more, to check that place is still active (`withoutInactiveTargets`). `options.overrides: false` gives the roles-only access the User
 * permissions drawer shows as "inherited" — never use it to authorise anything.
 */
export const loadAccess = async (
  client: AccessReader,
  user: { id: string; employeeId: string | null },
  options: { overrides?: boolean } = {},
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

  const overrides = options.overrides === false ? [] : await withoutInactiveTargets(client, await loadActiveOverrides(client, user.id));
  // Decision OWN-1: the organization owner holds every permission at `all` whatever their roles and overrides, and is not
  // an employee — so the access carries no employee record, and every self-service path (which reads `access.employeeId`)
  // refuses them, even where an older tenant still links the owner to a legacy record. `options.overrides: false` (the
  // drawer's "inherited" view) shows roles only.
  const owner = options.overrides !== false && (await isOrganizationOwner(client, user.id));
  return buildAccess({ userId: user.id, employeeId: owner ? null : user.employeeId, assignments, overrides, owner });
};

/**
 * Users holding an ACTIVE individual Allow of `permission` (optionally only at `scope`), for the few readers that list
 * "who holds a permission" from role grants instead of resolving each person (spec 78 §11). Add them to the role
 * holders, then pass everyone through `keepEffectiveHolders`.
 */
export const allowHolderIds = async (client: Pick<TenantTransactionClient, "userPermissionOverride">, permission: string, scope?: Scope): Promise<string[]> => {
  const rows = await client.userPermissionOverride.findMany({
    where: { permission, effect: "allow", revokedAt: null, ...(scope ? { scope } : {}) },
    select: { userId: true },
  });
  return [...new Set(rows.map((row) => row.userId))];
};

/**
 * Of `userIds` — people a reader found holding a permission through their roles or an individual Allow — those whose
 * EFFECTIVE access still passes `test`. Only people with an active override are re-read through `loadAccess` (a Deny
 * removes the permission, an Allow adds it); for everyone else the effective access is exactly the role union the
 * reader already matched, so the common case costs one extra query.
 */
export const keepEffectiveHolders = async (
  client: AccessReader & Pick<TenantTransactionClient, "user">,
  userIds: readonly string[],
  test: (access: Access) => boolean,
): Promise<string[]> => {
  if (userIds.length === 0) return [];
  const overridden = await client.userPermissionOverride.findMany({ where: { userId: { in: [...userIds] }, revokedAt: null }, select: { userId: true } });
  if (overridden.length === 0) return [...userIds];
  const users = await client.user.findMany({ where: { id: { in: [...new Set(overridden.map((row) => row.userId))] } }, select: { id: true, employeeId: true } });
  const failing = new Set<string>();
  for (const user of users) {
    if (!test(await loadAccess(client, user))) failing.add(user.id);
  }
  return userIds.filter((id) => !failing.has(id));
};

/** The same, starting from a user id. Needs a tenant context; fails closed (no access) if the user is not in it. */
export const resolveAccess = async (userId: string): Promise<Access> =>
  tenantTransaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, employeeId: true } });
    if (!user) return buildAccess({ userId, employeeId: null, assignments: [] });
    return loadAccess(tx, user);
  });

/** What an actor may do in role administration: give and take roles (`role:assign`), and ones that manage roles (`role:manage`). */
export type RoleAdminAuthority = {
  canAssignRoles: boolean;
  canManageRoles: boolean;
  /** Who is acting — the organization owner's own login may be changed only by the owner (decision OWN-1). */
  actorUserId?: string;
};

/**
 * The actor's role-administration authority, read again through `tx` — call it after `lockRoleAdministration`, so
 * a revoke, role change or disable of the actor that committed while this request waited for the lock is seen
 * (fix 09). The access `withTenant` resolved at the start of the request is not enough on its own: two admins
 * acting on each other at once would otherwise each act on authority the other had just taken away. A login that
 * is no longer active has none.
 */
export const resolveRoleAdminAuthority = async (
  tx: Pick<TenantTransactionClient, "user" | "userRole" | "roleGrant" | "userPermissionOverride" | "legalEntity" | "branch" | "tenant">,
  actorUserId: string,
): Promise<RoleAdminAuthority> => {
  const actor = await tx.user.findUnique({ where: { id: actorUserId }, select: { id: true, employeeId: true, status: true } });
  if (!actor || actor.status !== "active") return { canAssignRoles: false, canManageRoles: false, actorUserId };
  const access = await loadAccess(tx, actor);
  return { canAssignRoles: hasPermission(access, "role:assign"), canManageRoles: hasPermission(access, "role:manage"), actorUserId };
};

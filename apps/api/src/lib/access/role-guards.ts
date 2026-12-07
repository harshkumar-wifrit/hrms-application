// The checks every role-administration write makes inside its transaction (spec 26): serialise the writes,
// refuse a segregation-of-duties conflict, and never remove the tenant's last Super Admin.
//
// They are written to be called AFTER the change, inside the same transaction: they read what the
// transaction now holds, and throwing rolls the change back. That way the check cannot disagree with the
// write it guards.
import { AppError } from "../errors.js";
import { assertNoSodConflict, findSodConflict, grantedPermissions, sodMessage } from "./sod.js";
import type { TenantTransactionClient } from "../tenant-scope.js";
import type { RoleAdminAuthority } from "./access.js";

type Tx = Pick<TenantTransactionClient, "userRole" | "user" | "userPermissionOverride" | "$executeRaw">;

/** The code of the role the tenant's owners hold. Every tenant must keep at least one active holder. */
export const SUPER_ADMIN_ROLE_CODE = "super_admin";

type Grant = { permission: string; scope: string };

export const ASSIGN_ROLES_MESSAGE = "You don't have permission to give or take away roles.";
export const MANAGES_ROLES_MESSAGE = "Only a Super Admin can give or take away a role that manages roles or settings.";

/**
 * The permissions that administer roles or security settings. Holding any one (from a role or an individual Allow)
 * makes a person a PROTECTED administrator: ordinary HR permissions never change their record, roster or roles.
 */
export const ADMINISTRATIVE_PERMISSIONS = ["role:assign", "role:manage", "settings:manage"] as const;

/**
 * The permissions that make a role one that manages roles: `role:manage` (a Super Admin or a copy of one) and
 * `settings:manage`, which the templates give only to Super Admin ("the Settings screens stay Super Admin's").
 */
const ROLE_MANAGING_PERMISSIONS = ["role:manage", "settings:manage"] as const;

const holds = (grants: readonly Grant[], permissions: readonly string[]): boolean =>
  grants.some((grant) => permissions.includes(grant.permission) && grant.scope !== "none");

/** Whether these grants include a role-managing permission — the mark of a Super Admin or a copy of one. */
export const grantsRoleManagement = (grants: readonly Grant[]): boolean => holds(grants, ROLE_MANAGING_PERMISSIONS);

/** Whether these grants make the person a protected administrator (see `ADMINISTRATIVE_PERMISSIONS`). */
export const grantsAdministration = (grants: readonly Grant[]): boolean => holds(grants, ADMINISTRATIVE_PERMISSIONS);

/**
 * Why the actor may not act on a protected administrator (decision D-78-4, extended by PLT-004 to records, rosters and
 * roles), or null when they may. Someone who administers roles or security settings may be changed only by an actor
 * who could take those administrative roles away from them: role:assign, and role:manage for a person who manages roles.
 * `heldGrants` are the target's effective grants (roles plus individual Allows, Denies removed). `action` reads into the
 * message: "change the record of", "assign shifts to", ... Every protected-account check uses this one function.
 */
export const administratorRefusal = (authority: RoleAdminAuthority, heldGrants: readonly Grant[], action: string): string | null => {
  if (!grantsAdministration(heldGrants)) return null;
  if (!authority.canAssignRoles) return `You need permission to give and take away roles to ${action} someone who administers roles.`;
  if (!authority.canManageRoles && grantsRoleManagement(heldGrants)) return `Only a Super Admin can ${action} someone who manages roles.`;
  return null;
};

/**
 * Refuses (403) unless the actor may give — or take away — a role with these grants: `role:assign` for any role,
 * and `role:manage` as well for a role that itself manages roles. Otherwise someone who may only assign roles
 * could make themselves or an accomplice a Super Admin, which is what the split between the two permissions
 * prevents. Every path that changes which roles a person holds uses this — assign, revoke, the main-role change
 * and the role chosen at invite (fix 09) — with `authority` from `resolveRoleAdminAuthority` inside the lock.
 */
export const assertMayAdministerRole = (authority: RoleAdminAuthority, grants: readonly Grant[]): void => {
  if (!authority.canAssignRoles) throw new AppError(403, "FORBIDDEN", ASSIGN_ROLES_MESSAGE);
  if (!authority.canManageRoles && grantsRoleManagement(grants)) throw new AppError(403, "FORBIDDEN", MANAGES_ROLES_MESSAGE);
};

export const MANAGE_ROLES_MESSAGE = "You don't have permission to manage roles.";

/**
 * Refuses (403) unless the actor still holds `role:manage`: the permission the route guard checked, read again after
 * `lockRoleAdministration` (decision 09-6). Editing, copying, (de)activating a role, changing its second-factor rule
 * and confirming access in the review use it, so a Super Admin whose role was taken away by a write that committed
 * while this request waited for the lock cannot finish one.
 */
export const assertMayManageRoles = (authority: RoleAdminAuthority): void => {
  if (!authority.canManageRoles) throw new AppError(403, "FORBIDDEN", MANAGE_ROLES_MESSAGE);
};

/**
 * Refuses (403) to disable someone who administers roles unless the actor could take those roles away from them:
 * disabling a login removes everything it may do at once, so it needs at least the authority a revoke would. A
 * person holding no role-administration grant is disabled on `settings:manage` alone, as before (fix 09).
 * `heldGrants` are the grants of every active role the person holds.
 */
export const assertMayDisableHolder = (authority: RoleAdminAuthority, heldGrants: readonly Grant[]): void => {
  if (!holds(heldGrants, ["role:assign", "role:manage"])) return;
  if (!authority.canAssignRoles) {
    throw new AppError(403, "FORBIDDEN", "You need permission to give and take away roles to disable someone who administers roles.");
  }
  if (!authority.canManageRoles && grantsRoleManagement(heldGrants)) {
    throw new AppError(403, "FORBIDDEN", "Only a Super Admin can disable someone who manages roles.");
  }
};

/**
 * Serialises role-administration writes within a tenant. Every check below is "read, then decide", so two
 * of them running side by side could each pass on stale data — one assigning a role while another edits
 * the grants of a role the same person holds. A transaction-scoped advisory lock makes them take turns; it
 * is released at commit or rollback, and it is per tenant so one company never waits on another.
 */
export const lockRoleAdministration = async (tx: Tx, tenantId: string): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`role-admin:${tenantId}`}))`;
};

const userLabel = (user: { name: string | null; email: string; employee: { name: string } | null }): string =>
  user.employee?.name ?? user.name ?? user.email;

/**
 * Refuses (409) if any of these users now holds both halves of a segregation-of-duties pair across all of
 * their active roles AND their active individual Allows (spec 78 §12, RBAC-OVR-1). Denies are deliberately not
 * subtracted: a Deny never cures a conflict, so it cannot be used to hide one. `named` adds who, for a role edit that
 * touches many people at once.
 */
export const assertUsersConflictFree = async (tx: Tx, userIds: readonly string[], options: { named?: boolean } = {}): Promise<void> => {
  if (userIds.length === 0) return;

  const held = await tx.userRole.findMany({
    where: { userId: { in: [...userIds] }, role: { status: "active" } },
    select: { userId: true, role: { select: { grants: { select: { permission: true, scope: true } } } } },
  });
  const allows = await tx.userPermissionOverride.findMany({
    where: { userId: { in: [...userIds] }, revokedAt: null, effect: "allow" },
    select: { userId: true, permission: true, scope: true },
  });

  const byUser = new Map<string, { permission: string; scope: string }[]>();
  for (const row of held) {
    const grants = byUser.get(row.userId) ?? [];
    grants.push(...row.role.grants);
    byUser.set(row.userId, grants);
  }
  for (const allow of allows) {
    const grants = byUser.get(allow.userId) ?? [];
    grants.push({ permission: allow.permission, scope: allow.scope ?? "none" });
    byUser.set(allow.userId, grants);
  }

  for (const [userId, grants] of byUser) {
    const conflict = findSodConflict(grantedPermissions(grants));
    if (!conflict) continue;

    if (!options.named) throw new AppError(409, "CONFLICT", sodMessage(conflict));
    const user = await tx.user.findUnique({ where: { id: userId }, select: { name: true, email: true, employee: { select: { name: true } } } });
    throw new AppError(409, "CONFLICT", `${sodMessage(conflict)} for ${user ? userLabel(user) : "a user who holds this role"}`);
  }
};

/** The role's own grants must not hold both halves of a pair, whoever has it. */
export const assertGrantsConflictFree = (grants: Iterable<{ permission: string; scope: string }>): void => {
  assertNoSodConflict(grantedPermissions(grants));
};

/**
 * Refuses (409) to take Super Admin from the last active login that holds it — by revoking it, by changing the
 * person's main role, or by disabling them. Only an `active` login counts: a disabled one cannot sign in, and
 * neither can an invited one until they accept, which they may never do (fix 09; before it, an invited login
 * counted). `userId` is the person losing it.
 */
export const assertNotLastSuperAdmin = async (tx: Pick<Tx, "userRole">, userId: string): Promise<void> => {
  const others = await tx.userRole.count({
    where: {
      userId: { not: userId },
      role: { code: SUPER_ADMIN_ROLE_CODE, status: "active" },
      user: { status: "active" },
    },
  });
  if (others === 0) {
    throw new AppError(
      409,
      "CONFLICT",
      "This is the company's last Super Admin. Give Super Admin to someone else first, so the company is never left without one.",
    );
  }
};

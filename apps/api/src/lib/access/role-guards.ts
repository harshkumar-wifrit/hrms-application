// The checks every role-administration write makes inside its transaction (spec 26): serialise the writes,
// refuse a segregation-of-duties conflict, and never remove the tenant's last Super Admin.
//
// They are written to be called AFTER the change, inside the same transaction: they read what the
// transaction now holds, and throwing rolls the change back. That way the check cannot disagree with the
// write it guards.
import { AppError } from "../errors.js";
import { assertNoSodConflict, findSodConflict, grantedPermissions, sodMessage } from "./sod.js";
import type { TenantTransactionClient } from "../tenant-scope.js";

type Tx = Pick<TenantTransactionClient, "userRole" | "user" | "$executeRaw">;

/** The code of the role the tenant's owners hold. Every tenant must keep at least one active holder. */
export const SUPER_ADMIN_ROLE_CODE = "super_admin";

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
 * their active roles. `named` adds who, for a role edit that touches many people at once.
 */
export const assertUsersConflictFree = async (tx: Tx, userIds: readonly string[], options: { named?: boolean } = {}): Promise<void> => {
  if (userIds.length === 0) return;

  const held = await tx.userRole.findMany({
    where: { userId: { in: [...userIds] }, role: { status: "active" } },
    select: { userId: true, role: { select: { grants: { select: { permission: true, scope: true } } } } },
  });

  const byUser = new Map<string, { permission: string; scope: string }[]>();
  for (const row of held) {
    const grants = byUser.get(row.userId) ?? [];
    grants.push(...row.role.grants);
    byUser.set(row.userId, grants);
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
 * Refuses (409) to take Super Admin from the last active login that holds it. A disabled login does not
 * count — it cannot sign in. `userId` is the person losing it.
 */
export const assertNotLastSuperAdmin = async (tx: Pick<Tx, "userRole">, userId: string): Promise<void> => {
  const others = await tx.userRole.count({
    where: {
      userId: { not: userId },
      role: { code: SUPER_ADMIN_ROLE_CODE, status: "active" },
      user: { status: { not: "disabled" } },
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

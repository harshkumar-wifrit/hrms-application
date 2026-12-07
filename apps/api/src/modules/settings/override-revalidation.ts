// Role-change revalidation of individual overrides (spec 78 §10, RBAC-OVR-1).
//
// Every role-administration write that changes what someone holds (assign, revoke, main-role change, a role's grant
// edit) calls `beginOverrideRevalidation` BEFORE its write and `finishOverrideRevalidation` AFTER it (and after its
// segregation-of-duties check), all inside the same transaction and the role-administration lock. For each affected
// user who holds active overrides:
//   - an override that is no longer valid — its key or scope is no longer eligible, its target is no longer an active
//     place in the company, or a team/self Allow whose user has no employee record — is REVOKED (end reason
//     `revalidation`), audited (`user_permission.revoke`) and the user is told; invalid access is never silently kept;
//   - valid overrides stay (an Allow the new roles already cover is kept and shown as "no effect currently");
//   - if the change would leave pending approval steps with an ineligible approver, the WHOLE change is refused (409)
//     and nothing is revoked (decision D-78-3).
// Users without overrides are untouched: their role changes behave exactly as before spec 78.
import type { Scope } from "../../lib/access/rbac.js";
import { isAllowEligible, isDenyEligible } from "../../lib/access/override-policy.js";
import { assertResponsibilitiesKept, captureResponsibilities, type ResponsibilitySnapshot } from "../../lib/access/override-responsibilities.js";
import { writeAudit } from "../../lib/audit.js";
import type { TenantTransactionClient } from "../../lib/tenant-scope.js";
import { describeOverrideChange, notifyPermissionChange } from "./user-permission-notice.js";

type Tx = TenantTransactionClient;

export type RevalidationToken = { tenantId: string; userIds: string[]; snapshot: ResponsibilitySnapshot | null };

export type RevokedOverride = { userId: string; permission: string; rule: string };

/**
 * Filled by a role-change service with the overrides its revalidation revoked, so the route can return them as
 * `revokedOverrides` (spec 78 §10, §17: the Manage roles dialog tells the administrator). Assigned, never appended, so a
 * retried transaction cannot report a revocation twice; only read after the transaction has committed.
 */
export type RevalidationReport = { revokedOverrides: RevokedOverride[] };

const usersWithActiveOverrides = async (tx: Tx, userIds: readonly string[]): Promise<string[]> => {
  if (userIds.length === 0) return [];
  const rows = await tx.userPermissionOverride.findMany({ where: { userId: { in: [...userIds] }, revokedAt: null }, select: { userId: true } });
  return [...new Set(rows.map((row) => row.userId))];
};

/** Before the role write: who among `userIds` has overrides, and what open work they are eligible for right now. */
export const beginOverrideRevalidation = async (tx: Tx, tenantId: string, userIds: readonly string[]): Promise<RevalidationToken> => {
  const affected = await usersWithActiveOverrides(tx, userIds);
  if (affected.length === 0) return { tenantId, userIds: [], snapshot: null };
  return { tenantId, userIds: affected, snapshot: await captureResponsibilities(tx, tenantId, affected) };
};

type OverrideRow = {
  id: string;
  userId: string;
  permission: string;
  effect: "allow" | "deny";
  scope: string | null;
  scopeEntityId: string | null;
  scopeBranchId: string | null;
  scopeDepartmentId: string | null;
};

/** Why an active override is no longer valid, or null when it still is. Pure: the caller supplies what it looked up. */
export const overrideInvalidity = (
  row: OverrideRow,
  facts: { hasEmployee: boolean; activeEntityIds: ReadonlySet<string>; activeBranchIds: ReadonlySet<string>; departmentIds: ReadonlySet<string> },
): string | null => {
  if (row.effect === "deny") return isDenyEligible(row.permission) ? null : "this permission can no longer be denied per person";
  if (!isAllowEligible(row.permission, row.scope as Scope | null)) return "this permission can no longer be allowed per person at that scope";
  if (row.scope === "entity" && !(row.scopeEntityId && facts.activeEntityIds.has(row.scopeEntityId))) return "its legal entity is no longer active";
  if (row.scope === "branch" && !(row.scopeBranchId && facts.activeBranchIds.has(row.scopeBranchId))) return "its branch is no longer active";
  if (row.scope === "department" && !(row.scopeDepartmentId && facts.departmentIds.has(row.scopeDepartmentId))) return "its department no longer exists";
  if ((row.scope === "team" || row.scope === "self") && !facts.hasEmployee) return "the user has no employee record";
  return null;
};

/**
 * After the role write: revoke what is no longer valid, then refuse the whole change if open approvals would be left
 * without an eligible approver. `trigger` reads as "after <trigger>", e.g. "a role was removed".
 */
export const finishOverrideRevalidation = async (tx: Tx, token: RevalidationToken, trigger: string, actorUserId: string): Promise<RevokedOverride[]> => {
  if (token.userIds.length === 0) return [];

  const rows = (await tx.userPermissionOverride.findMany({
    where: { userId: { in: token.userIds }, revokedAt: null },
    select: { id: true, userId: true, permission: true, effect: true, scope: true, scopeEntityId: true, scopeBranchId: true, scopeDepartmentId: true },
  })) as OverrideRow[];
  const users = await tx.user.findMany({ where: { id: { in: token.userIds } }, select: { id: true, employeeId: true } });
  const withEmployee = new Set(users.filter((user) => user.employeeId).map((user) => user.id));

  const ids = (pick: (row: OverrideRow) => string | null): string[] => [...new Set(rows.map(pick).filter((id): id is string => id !== null))];
  const [entities, branches, departments] = await Promise.all([
    ids((row) => row.scopeEntityId).length ? tx.legalEntity.findMany({ where: { id: { in: ids((row) => row.scopeEntityId) }, status: "active" }, select: { id: true } }) : [],
    ids((row) => row.scopeBranchId).length ? tx.branch.findMany({ where: { id: { in: ids((row) => row.scopeBranchId) }, status: "active" }, select: { id: true } }) : [],
    ids((row) => row.scopeDepartmentId).length ? tx.department.findMany({ where: { id: { in: ids((row) => row.scopeDepartmentId) } }, select: { id: true } }) : [],
  ]);
  const activeEntityIds = new Set(entities.map((row) => row.id));
  const activeBranchIds = new Set(branches.map((row) => row.id));
  const departmentIds = new Set(departments.map((row) => row.id));

  const revoked: RevokedOverride[] = [];
  const now = new Date();
  for (const row of rows) {
    const rule = overrideInvalidity(row, { hasEmployee: withEmployee.has(row.userId), activeEntityIds, activeBranchIds, departmentIds });
    if (!rule) continue;
    const reason = `Revoked automatically after ${trigger}: ${rule}`;
    await tx.userPermissionOverride.update({
      where: { id: row.id },
      data: { revokedAt: now, revokedBy: actorUserId, revokeReason: reason, endReason: "revalidation" },
    });
    await writeAudit(tx, {
      tenantId: token.tenantId,
      actorUserId,
      action: "user_permission.revoke",
      recordType: "UserPermissionOverride",
      recordId: row.id,
      diff: { [row.permission]: { from: row.effect === "deny" ? "deny" : `allow:${row.scope}`, to: "inherit" } },
      reason,
    });
    revoked.push({ userId: row.userId, permission: row.permission, rule });
  }

  for (const userId of new Set(revoked.map((item) => item.userId))) {
    const mine = revoked.filter((item) => item.userId === userId);
    await notifyPermissionChange(tx, {
      tenantId: token.tenantId,
      userId,
      actorUserId,
      summary: `After ${trigger}, these individual permissions were removed because they no longer apply: ${mine
        .map((item) => `${describeOverrideChange(item.permission, null).replace(": back to role default", "")} (${item.rule})`)
        .join("; ")}.`,
    });
  }

  if (token.snapshot) await assertResponsibilitiesKept(tx, token.snapshot);
  return revoked;
};

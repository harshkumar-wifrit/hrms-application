import type { AccessReviewItem, AccessReviewResponse, ConfirmAccessInput, RevokeRoleInput } from "@hrms/shared";
import { writeAudit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { resolveRoleAdminAuthority } from "../../lib/access/access.js";
import { assertMayManageRoles, lockRoleAdministration } from "../../lib/access/role-guards.js";
import { isSensitivePermission } from "../../lib/access/sensitive-permissions.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { describeScopes } from "./role-labels.js";
import { revokeRole, type RoleContext } from "./role-service.js";
import { displayName } from "./user-service.js";
import type { RevalidationReport } from "./override-revalidation.js";
import { listOverrideReviewItems } from "./user-permission-service.js";

type ReviewContext = { tenantId: string; actorUserId: string };

/** Written when a reviewer confirms a row; the page reads the latest one per assignment. */
export const ACCESS_CONFIRM_ACTION = "access_review.confirm";

const USER_SELECT = { id: true, name: true, email: true, employee: { select: { name: true } } } as const;

/**
 * Every role assignment, held by a login that can still sign in, whose role is active and gives at least one
 * sensitive permission (PRD §7 rule 7). One row per assignment, not per person: the same person holding two
 * such roles appears twice, because Confirm and Revoke act on one assignment. Rows with the oldest
 * confirmation (or none) come first, so the page opens on what most needs a look. `overrides` lists the active
 * individual permission overrides to review alongside them (spec 78 §13).
 */
export const listAccessReview = async (): Promise<AccessReviewResponse> => {
  const overrides = await listOverrideReviewItems();
  const assignments = await tenantPrisma.userRole.findMany({
    where: { role: { status: "active" }, user: { status: { not: "disabled" } } },
    select: {
      id: true,
      userId: true,
      roleId: true,
      scopeEntityId: true,
      scopeBranchId: true,
      scopeDepartmentId: true,
      grantedBy: true,
      grantedAt: true,
      user: { select: USER_SELECT },
      role: { select: { name: true, grants: { select: { permission: true, scope: true } } } },
    },
  });

  const sensitive = assignments
    .map((row) => ({
      row,
      permissions: row.role.grants
        .filter((grant) => grant.scope !== "none" && isSensitivePermission(grant.permission))
        .map((grant) => grant.permission)
        .sort(),
    }))
    .filter(({ permissions }) => permissions.length > 0);
  if (sensitive.length === 0) return { items: [], overrides };

  const rows = sensitive.map(({ row }) => row);
  const grantorIds = [...new Set(rows.map((row) => row.grantedBy).filter((id) => id !== "system"))];
  const [scopes, confirmations, grantors] = await Promise.all([
    describeScopes(rows),
    tenantPrisma.auditLog.findMany({
      where: { action: ACCESS_CONFIRM_ACTION, recordType: "UserRole", recordId: { in: rows.map((row) => row.id) } },
      orderBy: { createdAt: "desc" },
      select: { recordId: true, actorUserId: true, createdAt: true },
    }),
    grantorIds.length ? tenantPrisma.user.findMany({ where: { id: { in: grantorIds } }, select: USER_SELECT }) : [],
  ]);

  const confirmerIds = [...new Set(confirmations.map((row) => row.actorUserId))];
  const confirmers = confirmerIds.length ? await tenantPrisma.user.findMany({ where: { id: { in: confirmerIds } }, select: USER_SELECT }) : [];
  const names = new Map([...grantors, ...confirmers].map((user) => [user.id, displayName(user)]));

  // Newest first, so the first hit per assignment is its latest confirmation.
  const latest = new Map<string, { at: Date; by: string }>();
  for (const row of confirmations) {
    if (!latest.has(row.recordId)) latest.set(row.recordId, { at: row.createdAt, by: row.actorUserId });
  }

  const items: AccessReviewItem[] = sensitive.map(({ row, permissions }) => {
    const confirmed = latest.get(row.id);
    return {
      id: row.id,
      userId: row.userId,
      userName: displayName(row.user),
      userEmail: row.user.email,
      roleId: row.roleId,
      roleName: row.role.name,
      scope: scopes.get(row.id) ?? null,
      sensitivePermissions: permissions,
      grantedBy: row.grantedBy === "system" ? "System" : (names.get(row.grantedBy) ?? "Unknown user"),
      grantedAt: row.grantedAt.toISOString(),
      lastConfirmedAt: confirmed ? confirmed.at.toISOString() : null,
      lastConfirmedBy: confirmed ? (names.get(confirmed.by) ?? "Unknown user") : null,
    };
  });

  return {
    items: items.sort(
      (a, b) =>
        (a.lastConfirmedAt ?? "").localeCompare(b.lastConfirmedAt ?? "") ||
        a.userName.localeCompare(b.userName, undefined, { sensitivity: "base" }) ||
        a.roleName.localeCompare(b.roleName),
    ),
    overrides,
  };
};

/**
 * "I have looked at this and it is still right." Writes one audit row against the assignment — the history
 * of who confirmed what and when is the audit log, not a table of its own. Refused for your own access: a
 * review that lets people sign off themselves is not a review. The reviewer's `role:manage` is read again under the
 * role-administration lock (decision 09-6): a confirmation from someone whose Super Admin role was taken away a
 * moment ago would be an attestation by a person no longer allowed to give one.
 */
export const confirmAccess = async (userRoleId: string, input: ConfirmAccessInput, ctx: ReviewContext): Promise<void> => {
  await tenantTransaction(async (tx) => {
    await lockRoleAdministration(tx, ctx.tenantId);
    assertMayManageRoles(await resolveRoleAdminAuthority(tx, ctx.actorUserId));

    const assignment = await tx.userRole.findUnique({
      where: { id: userRoleId },
      select: { id: true, userId: true },
    });
    if (!assignment) throw new AppError(404, "NOT_FOUND", "Role assignment not found");
    if (assignment.userId === ctx.actorUserId) {
      throw new AppError(409, "CONFLICT", "You can't confirm your own access. Ask another Super Admin to review it.");
    }

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: ACCESS_CONFIRM_ACTION,
      recordType: "UserRole",
      recordId: userRoleId,
      reason: input.note ?? undefined,
    });
  });
};

/** Removes the assignment from the review page: the same revoke as on the Users tab, with the same rules and audit row. */
export const revokeAccess = async (userRoleId: string, input: RevokeRoleInput, ctx: RoleContext, report?: RevalidationReport): Promise<void> => {
  const assignment = await tenantPrisma.userRole.findUnique({ where: { id: userRoleId }, select: { userId: true } });
  if (!assignment) throw new AppError(404, "NOT_FOUND", "Role assignment not found");
  await revokeRole(assignment.userId, userRoleId, input, ctx, report);
};

import { assertMayAdministerUserRoles } from "../../lib/access/target-protection.js";
import {
  type AssignRoleInput,
  type CloneRoleInput,
  type PermissionScope,
  type RevokeRoleInput,
  type RoleAssignmentOptions,
  type RolesMatrixResponse,
  type RoleStatus,
  type RoleStatusChangeInput,
  type SetRoleMfaInput,
  type TenantRole,
  type UpdateRoleGrantsInput,
  type UserRoleItem,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { notifyRoleChange } from "../../lib/notify/notify-role-change.js";
import { isPermission, isTargetedScope, PERMISSIONS, PERSONAL_SELF_SERVICE_PERMISSIONS, type Scope } from "../../lib/access/rbac.js";
import { resolveRoleAdminAuthority } from "../../lib/access/access.js";
import {
  assertGrantsConflictFree,
  assertMayAdministerRole,
  assertMayManageRoles,
  assertNotLastSuperAdmin,
  assertUsersConflictFree,
  lockRoleAdministration,
  SUPER_ADMIN_ROLE_CODE,
} from "../../lib/access/role-guards.js";
import { ROLE_TEMPLATE_CODES } from "../../lib/access/role-templates.js";
import { isMfaMandatoryRole } from "../../lib/mfa/mandatory-roles.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { beginOverrideRevalidation, finishOverrideRevalidation, type RevalidationReport } from "./override-revalidation.js";

/**
 * Who is acting, in which tenant. What the actor may do in role administration is not carried here: every write
 * below reads it again inside the role-administration lock (`resolveRoleAdminAuthority`, fix 09 and decision 09-6),
 * so authority taken away by a write that committed first is never used.
 */
export type RoleContext = { tenantId: string; actorUserId: string };

const roleNotFound = (): AppError => new AppError(404, "NOT_FOUND", "Role not found");
const userNotFound = (): AppError => new AppError(404, "NOT_FOUND", "User not found");
const fieldError = (field: string | undefined, message: string): AppError =>
  new AppError(400, "VALIDATION_ERROR", message, field);

const SELF_ASSIGNMENT_MESSAGE = "You can't change your own roles. Ask another Super Admin to do it.";

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

const templateOrder = (code: string): number => {
  const index = (ROLE_TEMPLATE_CODES as readonly string[]).indexOf(code);
  return index === -1 ? ROLE_TEMPLATE_CODES.length : index;
};

const byTemplateThenName = <T extends { code: string; name: string }>(a: T, b: T): number =>
  templateOrder(a.code) - templateOrder(b.code) || a.name.localeCompare(b.name);

type RoleRow = { id: string; code: string; name: string; isSystem: boolean; status: string; basedOn: string | null; requiresMfa?: boolean };

const toTenantRole = (row: RoleRow, userCount: number): TenantRole => ({
  id: row.id,
  code: row.code,
  name: row.name,
  isSystem: row.isSystem,
  status: row.status as RoleStatus,
  basedOn: row.basedOn,
  requiresMfa: row.requiresMfa ?? false,
  mfaMandatory: isMfaMandatoryRole(row),
  userCount,
});

/** Distinct users per role. A person holding a role twice (two departments) counts once. */
const countHolders = (rows: readonly { roleId: string; userId: string }[]): Map<string, number> => {
  const holders = new Map<string, Set<string>>();
  for (const { roleId, userId } of rows) holders.set(roleId, (holders.get(roleId) ?? new Set()).add(userId));
  return new Map([...holders].map(([roleId, users]) => [roleId, users.size]));
};

type Reader = Pick<typeof tenantPrisma, "userRole">;

const holdersOf = async (client: Reader, roleId: string): Promise<string[]> => {
  const rows = await client.userRole.findMany({ where: { roleId }, select: { userId: true } });
  return [...new Set(rows.map((row) => row.userId))];
};

/**
 * The tenant's permission matrix, built from its own role grants — so the Roles tab shows what the server
 * enforces for this tenant, including any edits. Templates first in PRD order, then custom roles.
 */
export const listRolesMatrix = async (): Promise<RolesMatrixResponse> => {
  const [rows, assignments] = await Promise.all([
    tenantPrisma.roleDefinition.findMany({
      select: {
        id: true,
        code: true,
        name: true,
        isSystem: true,
        status: true,
        basedOn: true,
        requiresMfa: true,
        grants: { select: { permission: true, scope: true } },
      },
    }),
    tenantPrisma.userRole.findMany({ select: { roleId: true, userId: true } }),
  ]);
  const counts = countHolders(assignments);
  const roles = [...rows].sort(byTemplateThenName);

  return {
    roles: roles.map((role) => toTenantRole(role, counts.get(role.id) ?? 0)),
    rows: PERMISSIONS.map((permission) => ({
      permission,
      scopes: Object.fromEntries(
        roles.map((role) => [
          role.code,
          (role.grants.find((grant) => grant.permission === permission)?.scope ?? "none") as PermissionScope,
        ]),
      ),
    })),
  };
};

/** Whether a role's grants are targeted scopes — if so, an assignment must say which entity, branch or department. */
export const roleNeedsTarget = (grants: readonly { scope: string }[]): boolean =>
  grants.some((grant) => isTargetedScope(grant.scope as Scope));

/** What the Manage roles dialog offers: the active roles, and the parts of the company a role can be limited to. */
export const listAssignmentOptions = async (): Promise<RoleAssignmentOptions> => {
  const [roles, entities, branches, departments] = await Promise.all([
    tenantPrisma.roleDefinition.findMany({
      where: { status: "active" },
      select: { id: true, code: true, name: true, isSystem: true, grants: { select: { scope: true } } },
    }),
    tenantPrisma.legalEntity.findMany({ where: { status: "active" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    tenantPrisma.branch.findMany({ where: { status: "active" }, orderBy: { name: "asc" }, select: { id: true, name: true, legalEntityId: true } }),
    tenantPrisma.department.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);

  return {
    roles: [...roles]
      .sort(byTemplateThenName)
      .map(({ id, code, name, isSystem, grants }) => ({ id, code, name, isSystem, needsTarget: roleNeedsTarget(grants) })),
    entities,
    branches,
    departments,
  };
};

type UserRoleRow = {
  id: string;
  userId: string;
  roleId: string;
  scopeEntityId: string | null;
  scopeBranchId: string | null;
  scopeDepartmentId: string | null;
  grantedBy: string;
  grantedAt: Date;
  role: { code: string; name: string };
};

const USER_ROLE_INCLUDE = { role: { select: { code: true, name: true } } } as const;

export const toUserRoleItem = (row: UserRoleRow): UserRoleItem => ({
  id: row.id,
  userId: row.userId,
  roleId: row.roleId,
  roleCode: row.role.code,
  roleName: row.role.name,
  scopeEntityId: row.scopeEntityId,
  scopeBranchId: row.scopeBranchId,
  scopeDepartmentId: row.scopeDepartmentId,
  grantedBy: row.grantedBy,
  grantedAt: row.grantedAt.toISOString(),
});

/**
 * Gives a user a role, optionally narrowed to one entity, branch or department. Takes effect on their next
 * request (withTenant reads their roles every time). Refused for yourself — nobody raises their own
 * permissions — and checked in this order: your own id (409, needs no lookup), then the user and the role
 * (404 — another tenant's id is simply not found), then the target (400), then segregation of duties across
 * everything the user would hold (409), which rolls the assignment back.
 */
export const assignRole = async (userId: string, input: AssignRoleInput, ctx: RoleContext, report?: RevalidationReport): Promise<UserRoleItem> => {
  if (userId === ctx.actorUserId) throw new AppError(409, "CONFLICT", SELF_ASSIGNMENT_MESSAGE);

  try {
    return await tenantTransaction(async (tx) => {
      await lockRoleAdministration(tx, ctx.tenantId);
      const authority = await resolveRoleAdminAuthority(tx, ctx.actorUserId);

      const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
      if (!user) throw userNotFound();

      const role = await tx.roleDefinition.findUnique({
        where: { id: input.roleId },
        select: { id: true, code: true, name: true, status: true, grants: { select: { permission: true, scope: true } } },
      });
      if (!role) throw roleNotFound();
      if (role.status !== "active") throw fieldError("roleId", "That role is inactive");
      assertMayAdministerRole(authority, role.grants);
      // PLT-004: the role being given is not the only thing at stake: a protected administrator's roles change only with
      // authority over them.
      await assertMayAdministerUserRoles(tx, authority, userId, "change the roles of");

      const targets = [
        ["scopeEntityId", input.scopeEntityId],
        ["scopeBranchId", input.scopeBranchId],
        ["scopeDepartmentId", input.scopeDepartmentId],
      ].filter((entry): entry is [string, string] => entry[1] !== null);

      if (targets.length > 1) throw fieldError(undefined, "Choose one scope: a legal entity, a branch or a department");

      if (roleNeedsTarget(role.grants)) {
        if (targets.length === 0) {
          throw fieldError(undefined, `${role.name} must be limited to a legal entity, a branch or a department`);
        }
      } else if (targets.length > 0) {
        throw fieldError(targets[0]![0], `${role.name} is not limited to a part of the company`);
      }

      // The target must be this tenant's own: the scoped client turns another tenant's id into null.
      const [field, id] = targets[0] ?? [];
      if (field && id) {
        const found =
          field === "scopeEntityId"
            ? await tx.legalEntity.findUnique({ where: { id }, select: { id: true } })
            : field === "scopeBranchId"
              ? await tx.branch.findUnique({ where: { id }, select: { id: true } })
              : await tx.department.findUnique({ where: { id }, select: { id: true } });
        if (!found) throw fieldError(field, "Choose one from your company");
      }

      const duplicate = await tx.userRole.findFirst({
        where: { userId, roleId: role.id, scopeEntityId: input.scopeEntityId, scopeBranchId: input.scopeBranchId, scopeDepartmentId: input.scopeDepartmentId },
        select: { id: true },
      });
      if (duplicate) throw new AppError(409, "CONFLICT", "This user already holds that role with the same scope");

      // Spec 78 §10: the user's individual overrides are revalidated against the new role set, in this transaction.
      const revalidation = await beginOverrideRevalidation(tx, ctx.tenantId, [userId]);
      const created = await tx.userRole.create({
        data: {
          tenantId: ctx.tenantId,
          userId,
          roleId: role.id,
          scopeEntityId: input.scopeEntityId,
          scopeBranchId: input.scopeBranchId,
          scopeDepartmentId: input.scopeDepartmentId,
          grantedBy: ctx.actorUserId,
        },
        include: USER_ROLE_INCLUDE,
      });

      // After the write, so the check sees the union the user would really hold; a conflict rolls it back.
      await assertUsersConflictFree(tx, [userId]);
      const revoked = await finishOverrideRevalidation(tx, revalidation, "a role was assigned", ctx.actorUserId);
      if (report) report.revokedOverrides = revoked;

      const diff: AuditDiff = { role: { from: null, to: role.code } };
      if (field && id) diff[field] = { from: null, to: id };
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "user_role.assign",
        recordType: "User",
        recordId: userId,
        diff,
        reason: input.reason,
      });
      await notifyRoleChange(tx, {
        tenantId: ctx.tenantId,
        userId,
        roleId: role.id,
        roleName: role.name,
        action: "user_role.assign",
        actorUserId: ctx.actorUserId,
        reason: input.reason,
      });

      return toUserRoleItem(created);
    });
  } catch (err) {
    // Two admins assigning the same role at once both pass the duplicate check; the unique index catches the second.
    if (isUniqueViolation(err)) throw new AppError(409, "CONFLICT", "This user already holds that role with the same scope");
    throw err;
  }
};

/**
 * Takes a role away from a user, effective on their next request. Refused for yourself, like `assignRole`,
 * and for the last Super Admin of the company.
 */
export const revokeRole = async (
  userId: string,
  userRoleId: string,
  input: RevokeRoleInput,
  ctx: RoleContext,
  report?: RevalidationReport,
): Promise<void> => {
  if (userId === ctx.actorUserId) throw new AppError(409, "CONFLICT", SELF_ASSIGNMENT_MESSAGE);

  await tenantTransaction(async (tx) => {
    await lockRoleAdministration(tx, ctx.tenantId);
    const authority = await resolveRoleAdminAuthority(tx, ctx.actorUserId);

    const current = await tx.userRole.findFirst({
      where: { id: userRoleId, userId },
      include: { role: { select: { id: true, code: true, name: true, grants: { select: { permission: true, scope: true } } } } },
    });
    if (!current) throw new AppError(404, "NOT_FOUND", "Role assignment not found");
    assertMayAdministerRole(authority, current.role.grants);
    await assertMayAdministerUserRoles(tx, authority, userId, "change the roles of");

    if (current.role.code === SUPER_ADMIN_ROLE_CODE) await assertNotLastSuperAdmin(tx, userId);

    const revalidation = await beginOverrideRevalidation(tx, ctx.tenantId, [userId]);
    await tx.userRole.delete({ where: { id: userRoleId } });
    const revoked = await finishOverrideRevalidation(tx, revalidation, "a role was removed", ctx.actorUserId);
    if (report) report.revokedOverrides = revoked;

    const diff: AuditDiff = { role: { from: current.role.code, to: null } };
    for (const [field, value] of [
      ["scopeEntityId", current.scopeEntityId],
      ["scopeBranchId", current.scopeBranchId],
      ["scopeDepartmentId", current.scopeDepartmentId],
    ] as const) {
      if (value) diff[field] = { from: value, to: null };
    }
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "user_role.revoke",
      recordType: "User",
      recordId: userId,
      diff,
      reason: input.reason,
    });
    await notifyRoleChange(tx, {
      tenantId: ctx.tenantId,
      userId,
      roleId: current.role.id,
      roleName: current.role.name,
      action: "user_role.revoke",
      actorUserId: ctx.actorUserId,
      reason: input.reason,
    });
  });
};

const slugify = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);

/**
 * Copies a role — its grants, not its holders — into a new custom role the tenant can edit. The copy's
 * `basedOn` is the template it descends from. Cloning grants nothing to anyone, so there is no
 * segregation-of-duties question yet: that comes when the copy is assigned or edited.
 */
export const cloneRole = async (roleId: string, input: CloneRoleInput, ctx: RoleContext): Promise<TenantRole> => {
  try {
    return await tenantTransaction(async (tx) => {
      await lockRoleAdministration(tx, ctx.tenantId);
      assertMayManageRoles(await resolveRoleAdminAuthority(tx, ctx.actorUserId));

      const source = await tx.roleDefinition.findUnique({
        where: { id: roleId },
        select: { id: true, code: true, name: true, isSystem: true, basedOn: true, requiresMfa: true, grants: { select: { permission: true, scope: true } } },
      });
      if (!source) throw roleNotFound();

      const sameName = await tx.roleDefinition.findFirst({
        where: { name: { equals: input.name, mode: "insensitive" } },
        select: { id: true },
      });
      if (sameName) throw fieldError("name", "A role with this name already exists");

      // `custom_<name>`, with a number on the end when that code is taken. Templates use bare codes, so a
      // custom role can never collide with one.
      const base = `custom_${slugify(input.name) || "role"}`;
      const taken = new Set((await tx.roleDefinition.findMany({ where: { code: { startsWith: base } }, select: { code: true } })).map((row) => row.code));
      let code = base;
      for (let suffix = 2; taken.has(code); suffix += 1) code = `${base}_${suffix}`;

      const basedOn = source.isSystem ? source.code : (source.basedOn ?? source.code);
      const created = await tx.roleDefinition.create({
        // A copy keeps the original's second-factor requirement.
        data: { tenantId: ctx.tenantId, code, name: input.name, isSystem: false, basedOn, requiresMfa: source.requiresMfa },
        select: { id: true, code: true, name: true, isSystem: true, status: true, basedOn: true, requiresMfa: true },
      });
      if (source.grants.length > 0) {
        await tx.roleGrant.createMany({
          data: source.grants.map((grant) => ({ tenantId: ctx.tenantId, roleId: created.id, permission: grant.permission, scope: grant.scope })),
        });
      }

      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "role.clone",
        recordType: "RoleDefinition",
        recordId: created.id,
        diff: { name: { from: null, to: input.name }, basedOn: { from: null, to: basedOn } },
        reason: input.reason,
      });
      await notifyRoleChange(tx, {
        tenantId: ctx.tenantId,
        userId: null,
        roleId: created.id,
        roleName: created.name,
        action: "role.clone",
        actorUserId: ctx.actorUserId,
        reason: input.reason,
      });

      return toTenantRole(created, 0);
    });
  } catch (err) {
    // Two admins cloning under the same name at once both pass the name check; the unique code catches the second.
    if (isUniqueViolation(err)) throw fieldError("name", "A role with this name already exists");
    throw err;
  }
};

/**
 * Sets the scope of some of a role's permissions (`none` removes the grant). Refused when the actor holds
 * the role being edited — nobody raises their own permissions — and an unchanged edit writes nothing.
 * Takes effect on the next request of everyone who holds the role.
 *
 * Before anything is written: the role must not itself hold both halves of a segregation-of-duties pair, and
 * an edit that makes a grant limited to a department/branch/entity is refused while holders have no such
 * limit set (their assignment would silently stop giving them that permission). After the writes, every
 * holder's union of roles is checked for a conflict; one rolls the whole edit back.
 */
export const updateRoleGrants = async (roleId: string, input: UpdateRoleGrantsInput, ctx: RoleContext, report?: RevalidationReport): Promise<TenantRole> => {
  return tenantTransaction(async (tx) => {
    await lockRoleAdministration(tx, ctx.tenantId);
    assertMayManageRoles(await resolveRoleAdminAuthority(tx, ctx.actorUserId));

    const role = await tx.roleDefinition.findUnique({
      where: { id: roleId },
      select: {
        id: true,
        code: true,
        name: true,
        isSystem: true,
        status: true,
        basedOn: true,
        requiresMfa: true,
        grants: { select: { id: true, permission: true, scope: true } },
      },
    });
    if (!role) throw roleNotFound();

    const held = await tx.userRole.findFirst({ where: { roleId, userId: ctx.actorUserId }, select: { id: true } });
    if (held) throw new AppError(409, "CONFLICT", "You can't edit a role you hold. Ask another Super Admin to do it.");

    for (const { permission, scope } of input.grants) {
      if (!isPermission(permission)) throw fieldError("grants", `Unknown permission: ${permission}`);
      // Personal self-service (clock in, regularize, apply for leave, resign) acts on one's own employment only; a wider
      // scope gives nothing more and misstates the role, so it is refused here as it is for individual overrides.
      if ((PERSONAL_SELF_SERVICE_PERMISSIONS as readonly string[]).includes(permission) && scope !== "self" && scope !== "none") {
        throw fieldError("grants", `${permission} can only be granted for the person's own record (self)`);
      }
    }

    const existing = new Map(role.grants.map((grant) => [grant.permission, grant]));
    const diff: AuditDiff = {};
    const changes: { permission: string; scope: PermissionScope; from: PermissionScope }[] = [];

    for (const { permission, scope } of input.grants) {
      const from: PermissionScope = (existing.get(permission)?.scope ?? "none") as PermissionScope;
      if (from === scope) continue;
      diff[permission] = { from, to: scope };
      changes.push({ permission, scope, from });
    }

    const holders = await holdersOf(tx, roleId);
    if (changes.length === 0) return toTenantRole(role, holders.length);

    const next = new Map(role.grants.map((grant) => [grant.permission, grant.scope as string]));
    for (const { permission, scope } of changes) {
      if (scope === "none") next.delete(permission);
      else next.set(permission, scope);
    }
    assertGrantsConflictFree([...next].map(([permission, scope]) => ({ permission, scope })));

    if (changes.some(({ scope }) => isTargetedScope(scope as Scope))) {
      const unlimited = await tx.userRole.count({
        where: { roleId, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null },
      });
      if (unlimited > 0) {
        throw new AppError(
          409,
          "CONFLICT",
          `${unlimited} ${unlimited === 1 ? "assignment of" : "assignments of"} ${role.name} ${unlimited === 1 ? "has" : "have"} no department, branch or legal entity set, so this change would give them nothing for that permission. Reassign ${unlimited === 1 ? "it" : "them"} with a scope first.`,
        );
      }
    }

    const revalidation = await beginOverrideRevalidation(tx, ctx.tenantId, holders);
    for (const { permission, scope } of changes) {
      const current = existing.get(permission);
      if (scope === "none") {
        if (current) await tx.roleGrant.delete({ where: { id: current.id } });
      } else if (current) {
        await tx.roleGrant.update({ where: { id: current.id }, data: { scope } });
      } else {
        await tx.roleGrant.create({ data: { tenantId: ctx.tenantId, roleId, permission, scope } });
      }
    }

    // A holder's other roles may already carry the other half of a pair; only an active role counts.
    if (role.status === "active") await assertUsersConflictFree(tx, holders, { named: true });
    const revoked = await finishOverrideRevalidation(tx, revalidation, `a change to the permissions of the role ${role.name}`, ctx.actorUserId);
    if (report) report.revokedOverrides = revoked;

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "role.update_grants",
      recordType: "RoleDefinition",
      recordId: roleId,
      diff,
      reason: input.reason,
    });
    await notifyRoleChange(tx, {
      tenantId: ctx.tenantId,
      userId: null,
      roleId,
      roleName: role.name,
      action: "role.update_grants",
      actorUserId: ctx.actorUserId,
      reason: input.reason,
    });

    return toTenantRole(role, holders.length);
  });
};

/**
 * Deactivates a role — never deletes it. The PRD does not say what happens to people who still hold it, so
 * this refuses (409, with the count) until they have been given something else: a role that quietly stopped
 * giving access would be a surprise nobody asked for. Reactivating is the way back.
 */
export const deactivateRole = async (roleId: string, input: RoleStatusChangeInput, ctx: RoleContext): Promise<TenantRole> =>
  changeRoleStatus(roleId, "inactive", input, ctx);

export const reactivateRole = async (roleId: string, input: RoleStatusChangeInput, ctx: RoleContext): Promise<TenantRole> =>
  changeRoleStatus(roleId, "active", input, ctx);

const changeRoleStatus = async (
  roleId: string,
  status: RoleStatus,
  input: RoleStatusChangeInput,
  ctx: RoleContext,
): Promise<TenantRole> => {
  return tenantTransaction(async (tx) => {
    await lockRoleAdministration(tx, ctx.tenantId);
    assertMayManageRoles(await resolveRoleAdminAuthority(tx, ctx.actorUserId));

    const role = await tx.roleDefinition.findUnique({
      where: { id: roleId },
      select: { id: true, code: true, name: true, isSystem: true, status: true, basedOn: true, requiresMfa: true },
    });
    if (!role) throw roleNotFound();

    const holders = await holdersOf(tx, roleId);
    // Already in the wanted state: nothing to change, nothing to audit.
    if (role.status === status) return toTenantRole(role, holders.length);

    if (status === "inactive" && holders.length > 0) {
      throw new AppError(
        409,
        "CONFLICT",
        `${holders.length} ${holders.length === 1 ? "user still holds" : "users still hold"} ${role.name}. Give them another role and take this one away first.`,
      );
    }

    const updated = await tx.roleDefinition.update({
      where: { id: roleId },
      data: { status },
      select: { id: true, code: true, name: true, isSystem: true, status: true, basedOn: true, requiresMfa: true },
    });

    const action = status === "inactive" ? "role.deactivate" : "role.reactivate";
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action,
      recordType: "RoleDefinition",
      recordId: roleId,
      diff: { status: { from: role.status, to: status } },
      reason: input.reason,
    });
    await notifyRoleChange(tx, {
      tenantId: ctx.tenantId,
      userId: null,
      roleId,
      roleName: role.name,
      action,
      actorUserId: ctx.actorUserId,
      reason: input.reason,
    });

    return toTenantRole(updated, holders.length);
  });
};

/**
 * Marks a role as one whose holders must sign in with a second factor (spec 32, PLT-002 "tenants may mark additional
 * roles"). The roles PLT-002 itself names — and any copy of them — are required whatever this says, so they cannot be
 * un-required (409). Holders are told (NT-06); one who has no factor yet is held to the set-up page on their next request.
 */
export const setRoleRequiresMfa = async (roleId: string, input: SetRoleMfaInput, ctx: RoleContext): Promise<TenantRole> =>
  tenantTransaction(async (tx) => {
    await lockRoleAdministration(tx, ctx.tenantId);
    assertMayManageRoles(await resolveRoleAdminAuthority(tx, ctx.actorUserId));

    const role = await tx.roleDefinition.findUnique({
      where: { id: roleId },
      select: { id: true, code: true, name: true, isSystem: true, status: true, basedOn: true, requiresMfa: true },
    });
    if (!role) throw roleNotFound();

    const holders = await holdersOf(tx, roleId);
    if (!input.requiresMfa && isMfaMandatoryRole(role)) {
      throw new AppError(409, "CONFLICT", `${role.name} always requires two-factor authentication and cannot be switched off.`);
    }
    // Already as asked: nothing to change, nothing to audit.
    if (role.requiresMfa === input.requiresMfa) return toTenantRole(role, holders.length);

    const updated = await tx.roleDefinition.update({
      where: { id: roleId },
      data: { requiresMfa: input.requiresMfa },
      select: { id: true, code: true, name: true, isSystem: true, status: true, basedOn: true, requiresMfa: true },
    });
    const action = input.requiresMfa ? "role.require_mfa" : "role.unrequire_mfa";
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action,
      recordType: "RoleDefinition",
      recordId: roleId,
      diff: { requiresMfa: { from: role.requiresMfa, to: input.requiresMfa } },
      reason: input.reason,
    });
    await notifyRoleChange(tx, {
      tenantId: ctx.tenantId,
      userId: null,
      roleId,
      roleName: role.name,
      action,
      actorUserId: ctx.actorUserId,
      reason: input.reason,
    });

    return toTenantRole(updated, holders.length);
  });

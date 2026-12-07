import crypto from "node:crypto";
import bcrypt from "bcrypt";
import {
  ROLE_LABELS,
  UserStatus,
  type ChangeUserRoleInput,
  type InviteUserInput,
  type ManagerOption,
  type Role,
  type SettingsUser,
  type UserRoleChip,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { authScopeOf } from "../../lib/auth/auth-transaction.js";
import { sendAuthLink } from "../../lib/auth/auth-notices.js";
import { notifyRoleChange } from "../../lib/notify/notify-role-change.js";
import { resolveRoleAdminAuthority, type RoleAdminAuthority } from "../../lib/access/access.js";
import { assertMayAdministerUserRoles, assertMayChangeUserAccount, protectedUsersBeyondAuthority } from "../../lib/access/target-protection.js";
import { isInWorkforce, workforceWhere } from "../../lib/access/ownership.js";
import { isPrimaryRole, primaryRoleGrants, swapPrimaryRole } from "../../lib/access/primary-role.js";
import {
  assertMayAdministerRole,
  assertMayDisableHolder,
  assertNotLastSuperAdmin,
  assertUsersConflictFree,
  lockRoleAdministration,
  SUPER_ADMIN_ROLE_CODE,
} from "../../lib/access/role-guards.js";
import { PRIMARY_ROLE_TEMPLATE } from "../../lib/access/role-templates.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { beginOverrideRevalidation, finishOverrideRevalidation, type RevalidationReport } from "./override-revalidation.js";
import { buildRoleChips } from "./role-labels.js";

type UserContext = { tenantId: string; actorUserId: string };

const PASSWORD_SALT_ROUNDS = 12;
const LINK_OPTION_LIMIT = 20;

type UserRow = {
  id: string;
  name: string | null;
  email: string;
  role: Role | string;
  status: UserStatus | string;
  lastSignIn: Date | null;
  employee: { id: string; code: string; name: string } | null;
};

const USER_INCLUDE = { employee: { select: { id: true, code: true, name: true } } } as const;

/** The employee's name wins (it is the HR record), then the name given at invite, then the email. */
export const displayName = (user: { name: string | null; email: string; employee: { name: string } | null }): string =>
  user.employee?.name ?? user.name ?? user.email;

export const toSettingsUser = (user: UserRow, roles: UserRoleChip[] = []): SettingsUser => ({
  id: user.id,
  name: displayName(user),
  email: user.email,
  role: user.role as Role,
  status: user.status as UserStatus,
  employee: user.employee,
  lastSignIn: user.lastSignIn ? user.lastSignIn.toISOString() : null,
  roles,
});

type ChipReader = Pick<TenantTransactionClient, "userRole" | "legalEntity" | "branch" | "department">;

/** The roles each of these users holds, read through `client` so a transaction sees its own writes. */
const loadRoleChips = async (client: ChipReader, userIds: readonly string[]): Promise<Map<string, UserRoleChip[]>> => {
  if (userIds.length === 0) return new Map();
  const rows = await client.userRole.findMany({
    where: { userId: { in: [...userIds] } },
    select: {
      id: true,
      userId: true,
      roleId: true,
      scopeEntityId: true,
      scopeBranchId: true,
      scopeDepartmentId: true,
      role: { select: { code: true, name: true } },
    },
  });
  return buildRoleChips(rows, client);
};

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

const userNotFound = (): AppError => new AppError(404, "NOT_FOUND", "User not found");

const fieldError = (field: string, message: string): AppError => new AppError(400, "VALIDATION_ERROR", message, field);

// A login's email is unique across every company (spec 31: sign-in finds the company from the email alone), so
// this cannot say whose it is — and a login in another company is invisible to the check below, only the index sees it.
const EMAIL_TAKEN = "A login with this email already exists";

/** Invite links an admin may send to one person per hour, resends included. */
const MAX_INVITES_PER_HOUR = 5;

/**
 * Refuses (403) unless the actor may give or take away the template this primary role maps to — the same rule as
 * assigning or revoking that role directly (fix 09). The grants are this tenant's live ones.
 */
const assertMayAdministerPrimaryRole = async (
  tx: TenantTransactionClient,
  tenantId: string,
  authority: RoleAdminAuthority,
  role: string,
): Promise<void> => {
  assertMayAdministerRole(authority, isPrimaryRole(role) ? await primaryRoleGrants(tx, tenantId, role) : []);
};

/** Runs inside the tenant context set up by withTenant — tenantPrisma scopes the query to it. */
export const listUsers = async (actorUserId: string): Promise<SettingsUser[]> => {
  const rows = await tenantPrisma.user.findMany({ include: USER_INCLUDE });
  // PLT-004: per person, whether the viewer may change them — the screens hide what the API would refuse.
  const beyond = await protectedUsersBeyondAuthority(tenantPrisma, actorUserId, "change the roles of");
  const chips = await loadRoleChips(tenantPrisma, rows.map((row) => row.id));
  // Who has a second factor on, so the list can offer a reset only where there is something to reset (spec 32).
  const factors = await tenantPrisma.mfaFactor.findMany({ where: { confirmedAt: { not: null } }, select: { userId: true } });
  const enrolled = new Set(factors.map((factor) => factor.userId));
  return rows
    .map((row) => ({ ...toSettingsUser(row, chips.get(row.id) ?? []), mfaEnrolled: enrolled.has(row.id), canAdminister: !beyond.has(row.id) }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
};

/** Active employees who do not have a login yet — who an invite can be linked to. Matched on the server. */
export const searchLinkableEmployees = async (query: string): Promise<ManagerOption[]> => {
  const q = query.trim();
  return tenantPrisma.employee.findMany({
    where: {
      // Decision OWN-1: the owner's legacy record is not an employee anyone can sign in as.
      ...(await workforceWhere(tenantPrisma)),
      status: "active",
      user: { is: null },
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" as const } },
              { code: { contains: q, mode: "insensitive" as const } },
            ],
          }
        : {}),
    },
    orderBy: { name: "asc" },
    take: LINK_OPTION_LIMIT,
    select: { id: true, code: true, name: true },
  });
};

/**
 * Creates a login in `invited` status and emails the person a single-use link to choose their password (spec 31,
 * PLT-008). Until they do, the password is an unusable random placeholder, so the account cannot be signed in to. The
 * email must be new across every company, and a linked employee must be one of this tenant's active employees without
 * a login — checked here because `User.employeeId` is a unique column the database would otherwise reject with an
 * unhelpful error.
 */
export const inviteUser = async (input: InviteUserInput, ctx: UserContext): Promise<SettingsUser> => {
  const placeholderPassword = await bcrypt.hash(crypto.randomBytes(32).toString("hex"), PASSWORD_SALT_ROUNDS);

  try {
    return await tenantTransaction(async (tx) => {
      // An invite gives the new login a role, so it is role administration (fix 09): `role:assign`, and `role:manage`
      // as well for a role that manages roles — otherwise a settings manager could invite a second Super Admin
      // account of their own. Read inside the lock, so authority taken away a moment ago is not used.
      await lockRoleAdministration(tx, ctx.tenantId);
      await assertMayAdministerPrimaryRole(tx, ctx.tenantId, await resolveRoleAdminAuthority(tx, ctx.actorUserId), input.role);

      const clash = await tx.user.findFirst({ where: { email: { equals: input.email, mode: "insensitive" } } });
      if (clash) throw fieldError("email", EMAIL_TAKEN);

      if (input.employeeId) {
        // tenantPrisma adds tenantId, so another tenant's employee id resolves to null here.
        const employee = await tx.employee.findUnique({
          where: { id: input.employeeId },
          select: { status: true, user: { select: { id: true } } },
        });
        if (!employee || !(await isInWorkforce(tx, input.employeeId))) throw fieldError("employeeId", "Choose an employee from your company");
        if (employee.status !== "active") throw fieldError("employeeId", "This employee has left the company");
        if (employee.user) throw fieldError("employeeId", "This employee already has a login");
      }

      const created = await tx.user.create({
        data: {
          tenantId: ctx.tenantId,
          name: input.name,
          email: input.email,
          password: placeholderPassword,
          role: input.role,
          status: UserStatus.Invited,
          employeeId: input.employeeId,
        },
        include: USER_INCLUDE,
      });
      // The primary role grants nothing by itself; this is what gives the new login its access.
      await swapPrimaryRole(tx, { tenantId: ctx.tenantId, userId: created.id, from: null, to: input.role, grantedBy: ctx.actorUserId });

      const diff: AuditDiff = {
        name: { from: null, to: input.name },
        email: { from: null, to: input.email },
        role: { from: null, to: input.role },
      };
      if (input.employeeId) diff.employeeId = { from: null, to: input.employeeId };

      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "user.invite",
        recordType: "User",
        recordId: created.id,
        diff,
      });
      // In the same transaction: if the invite cannot be recorded, nobody is emailed a link to an account that is not there.
      await sendAuthLink(authScopeOf(tx, ctx.tenantId), created, "invite");

      return toSettingsUser(created, (await loadRoleChips(tx, [created.id])).get(created.id) ?? []);
    });
  } catch (err) {
    // Two admins inviting the same email at once both pass the check above; the unique index catches the second.
    if (isUniqueViolation(err)) throw fieldError("email", EMAIL_TAKEN);
    throw err;
  }
};

/**
 * Sends a still-invited person a fresh invite link; the link they were sent before stops working. Capped per person
 * per hour (from the database, so it holds across instances) and audited. Someone who has already chosen a password
 * has nothing to resend (409).
 */
export const resendInvite = async (id: string, ctx: UserContext): Promise<SettingsUser> =>
  tenantTransaction(async (tx) => {
    const current = await tx.user.findUnique({ where: { id }, include: USER_INCLUDE });
    if (!current) throw userNotFound();
    if (current.status !== UserStatus.Invited) {
      throw new AppError(409, "CONFLICT", current.status === UserStatus.Disabled ? "This user is disabled." : "This user has already accepted their invite.");
    }

    const recent = await tx.passwordResetToken.count({
      where: { userId: id, purpose: "invite", createdAt: { gt: new Date(Date.now() - 60 * 60_000) } },
    });
    if (recent >= MAX_INVITES_PER_HOUR) {
      throw new AppError(429, "TOO_MANY_REQUESTS", "This person has been sent several invites already. Try again later.");
    }

    await sendAuthLink(authScopeOf(tx, ctx.tenantId), current, "invite");
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "auth.invite_resend",
      recordType: "User",
      recordId: id,
    });
    return toSettingsUser(current, (await loadRoleChips(tx, [id])).get(id) ?? []);
  });

/**
 * Signs a user out of every device (spec 31, PLT-003) without disabling them — for a lost laptop or a suspect session.
 * Their next request is refused and they sign in again. Audited against the user, with the admin as actor.
 */
export const revokeUserSessions = async (id: string, ctx: UserContext): Promise<{ revoked: number }> =>
  tenantTransaction(async (tx) => {
    // Looked up through the tenant scope, so another company's user id is a 404 and its tokens are never touched.
    const current = await tx.user.findUnique({ where: { id }, select: { id: true } });
    if (!current) throw userNotFound();
    // PLT-004: signing a protected administrator out of every device is a security change: authority over them first.
    await assertMayChangeUserAccount(tx, ctx, id, "sign out");

    const result = await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "session.revoke",
      recordType: "User",
      recordId: id,
      diff: { scope: { from: null, to: "all" }, sessions: { from: null, to: result.count } },
    });
    return { revoked: result.count };
  });

/**
 * Changes a user's primary role (the home page and label, shown in Manage roles as "Main role") and swaps
 * the matching template role, which is what changes what they may do. Takes effect on their next request:
 * `withTenant` reads their roles from the database, not the token. An admin cannot change their own role,
 * the last Super Admin cannot be moved off Super Admin, and — like assigning a role — the result must not
 * let one person both halves of a segregation-of-duties pair. The change takes one template away and gives
 * another, so the actor needs the authority to do both — `role:assign`, plus `role:manage` when either role
 * manages roles (fix 09) — read again inside the lock.
 */
export const changeUserRole = async (id: string, input: ChangeUserRoleInput, ctx: UserContext, report?: RevalidationReport): Promise<SettingsUser> => {
  if (id === ctx.actorUserId) {
    throw new AppError(409, "CONFLICT", "You can't change your own role. Ask another Tenant Admin to do it.");
  }

  return tenantTransaction(async (tx) => {
    await lockRoleAdministration(tx, ctx.tenantId);
    const authority = await resolveRoleAdminAuthority(tx, ctx.actorUserId);
    assertMayAdministerRole(authority, []);

    const current = await tx.user.findUnique({ where: { id }, include: USER_INCLUDE });
    if (!current) throw userNotFound();
    await assertMayAdministerUserRoles(tx, authority, id, "change the roles of");

    // Unchanged role is a no-op: no write, no audit row.
    if (current.role === input.role) return toSettingsUser(current, (await loadRoleChips(tx, [id])).get(id) ?? []);

    await assertMayAdministerPrimaryRole(tx, ctx.tenantId, authority, current.role);
    await assertMayAdministerPrimaryRole(tx, ctx.tenantId, authority, input.role);

    if (isPrimaryRole(current.role) && PRIMARY_ROLE_TEMPLATE[current.role] === "super_admin") {
      await assertNotLastSuperAdmin(tx, id);
    }

    const revalidation = await beginOverrideRevalidation(tx, ctx.tenantId, [id]);
    const updated = await tx.user.update({ where: { id }, data: { role: input.role }, include: USER_INCLUDE });
    await swapPrimaryRole(tx, {
      tenantId: ctx.tenantId,
      userId: id,
      from: current.role as Role,
      to: input.role,
      grantedBy: ctx.actorUserId,
    });
    await assertUsersConflictFree(tx, [id]);
    const revoked = await finishOverrideRevalidation(tx, revalidation, "a main role change", ctx.actorUserId);
    if (report) report.revokedOverrides = revoked;
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "user.role_change",
      recordType: "User",
      recordId: id,
      diff: { role: { from: current.role, to: input.role } },
      reason: input.reason,
    });
    await notifyRoleChange(tx, {
      tenantId: ctx.tenantId,
      userId: id,
      roleId: null,
      roleName: ROLE_LABELS[input.role],
      action: "user.role_change",
      actorUserId: ctx.actorUserId,
      reason: input.reason,
    });

    return toSettingsUser(updated, (await loadRoleChips(tx, [id])).get(id) ?? []);
  });
};

/**
 * Disables a login *and* revokes every live refresh token for it, in one transaction. Revoking is the
 * point: a disable that only blocked the next sign-in would leave an existing session working. After
 * this, `withTenant` refuses the user's access token immediately, the refresh endpoint refuses their
 * refresh token, and `/me` 401s — so their next request pushes them to /login.
 *
 * Disabling someone takes all their access at once, so it is guarded like taking their roles away (fix 09): under
 * the role-administration lock, someone who administers roles can only be disabled by an actor who could revoke
 * those roles, and the company's last active Super Admin cannot be disabled at all.
 */
export const disableUser = async (id: string, ctx: UserContext): Promise<SettingsUser> => {
  if (id === ctx.actorUserId) {
    throw new AppError(409, "CONFLICT", "You can't disable your own account.");
  }

  return tenantTransaction(async (tx) => {
    await lockRoleAdministration(tx, ctx.tenantId);

    const current = await tx.user.findUnique({ where: { id }, include: USER_INCLUDE });
    if (!current) throw userNotFound();

    if (current.status === UserStatus.Disabled) return toSettingsUser(current, (await loadRoleChips(tx, [id])).get(id) ?? []);

    // Only active roles give anything, so only they make the person someone to protect.
    const held = await tx.userRole.findMany({
      where: { userId: id, role: { status: "active" } },
      select: { role: { select: { code: true, grants: { select: { permission: true, scope: true } } } } },
    });
    const authority = await resolveRoleAdminAuthority(tx, ctx.actorUserId);
    assertMayDisableHolder(authority, held.flatMap((row) => row.role.grants));
    // PLT-004: the same authority that would take a protected administrator's roles away is needed to disable them.
    await assertMayAdministerUserRoles(tx, authority, id, "disable");
    if (held.some((row) => row.role.code === SUPER_ADMIN_ROLE_CODE)) await assertNotLastSuperAdmin(tx, id);

    const updated = await tx.user.update({
      where: { id },
      data: { status: UserStatus.Disabled },
      include: USER_INCLUDE,
    });
    // RefreshToken has no tenantId of its own; the user above was looked up through the tenant scope, so
    // this id is already known to belong to the caller's tenant.
    await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "user.disable",
      recordType: "User",
      recordId: id,
      diff: { status: { from: current.status, to: UserStatus.Disabled } },
    });

    return toSettingsUser(updated, (await loadRoleChips(tx, [id])).get(id) ?? []);
  });
};

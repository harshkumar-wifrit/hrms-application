// Protected administrative accounts (PLT-004; decision D-78-4). A person who administers roles or security settings — holds
// role:assign, role:manage or settings:manage, from a role or an individual Allow — is a PROTECTED target. Ordinary
// company-wide permissions (employee:write, roster:assign, shift:manage, field:*:write, employee:write, ...) do not, on their
// own, let an actor change that person's employee record, shifts, roster, roles, sessions or two-factor sign-in. The actor
// needs the authority that could take the administrative roles away (`administratorRefusal`, role-guards.ts): role:assign,
// and role:manage for someone who manages roles or settings.
//
// Every check reads the target's EFFECTIVE access (`loadAccess`), so a role, a revoke or an individual override that makes
// someone an administrator counts on the next request. A check on a protected target re-reads the target and the actor's
// authority under the role-administration lock (Fix 09 / decision 09-6), so a change that commits while the request waits
// is seen. Refusals are 403 and nothing is written. Display helpers answer "may the viewer change this?" for the screens
// without locking; every write checks again.
import { AppError } from "../errors.js";
import { keepEffectiveHolders, loadAccess, resolveRoleAdminAuthority, type RoleAdminAuthority } from "./access.js";
import { hasPermission, type Access } from "./rbac.js";
import { administratorRefusal, ADMINISTRATIVE_PERMISSIONS, lockRoleAdministration } from "./role-guards.js";
import type { TenantTransactionClient } from "../tenant-scope.js";
import { OWNER_ACCOUNT_MESSAGE, outsideWorkforceIds, ownerUserIdOf } from "./ownership.js";
import { getTenantContext } from "../tenant-scope.js";

/** What these checks read: users, their roles and overrides, and the places an Allow may name. */
type Reader = Pick<TenantTransactionClient, "user" | "userRole" | "roleGrant" | "userPermissionOverride" | "legalEntity" | "branch" | "tenant">;
/** A reader that may also take the role-administration lock (a transaction). */
type Writer = Reader & Pick<TenantTransactionClient, "$executeRaw">;

export type ProtectionActor = { tenantId: string; actorUserId: string };

/** Whether this access holds an administrative permission, from a role or an individual Allow. */
export const isProtectedAdministrator = (access: Access): boolean => ADMINISTRATIVE_PERMISSIONS.some((permission) => hasPermission(access, permission));

const grantsOf = (access: Access): { permission: string; scope: string }[] =>
  [...access.grants].map(([permission, grant]) => ({ permission, scope: grant.scope }));

/**
 * Decision OWN-1: the organization owner's login is changed only by the owner. Checked before, and independently of, the
 * administrator rule below — role:assign, role:manage, a copy of Super Admin, several roles or an individual Allow
 * never reach the owner.
 */
const assertNotOwnerTarget = (target: Access, actorUserId: string | undefined): void => {
  if (target.owner && target.userId !== actorUserId) throw new AppError(403, "FORBIDDEN", OWNER_ACCOUNT_MESSAGE);
};

/** The effective access of a login, read through the caller's client. */
const accessOfUser = async (db: Reader, userId: string): Promise<Access | null> => {
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, employeeId: true } });
  return user ? loadAccess(db, user) : null;
};

/** The effective access of the login behind an employee record, or null when the employee has no login. */
const accessOfEmployeeLogin = async (db: Reader, employeeId: string): Promise<Access | null> => {
  const login = await db.user.findFirst({ where: { employeeId }, select: { id: true, employeeId: true } });
  return login ? loadAccess(db, login) : null;
};

/**
 * The shared write guard: a protected target is re-read under the role-administration lock, then judged against the
 * actor's live authority. An ordinary target costs one read and no lock.
 */
const guardTarget = async (tx: Writer, actor: ProtectionActor, readTarget: () => Promise<Access | null>, action: string): Promise<void> => {
  const before = await readTarget();
  if (before) assertNotOwnerTarget(before, actor.actorUserId);
  if (!before || !isProtectedAdministrator(before)) return;

  await lockRoleAdministration(tx, actor.tenantId);
  const target = await readTarget();
  if (target) assertNotOwnerTarget(target, actor.actorUserId);
  if (!target || !isProtectedAdministrator(target)) return;
  const authority = await resolveRoleAdminAuthority(tx, actor.actorUserId);
  const refusal = administratorRefusal(authority, grantsOf(target), action);
  if (refusal) throw new AppError(403, "FORBIDDEN", refusal);
};

/**
 * Refuses (403) when the actor may not change this employee's record, shifts, roster or roles because the person is a
 * protected administrator beyond the actor's authority. `action` reads into the message ("change the record of", ...).
 */
export const assertMayChangeEmployeeAccount = async (tx: Writer, actor: ProtectionActor, employeeId: string, action = "change the record of"): Promise<void> => {
  // Decision OWN-1: the owner's legacy employee record is outside the workforce — no record, roster, shift or lifecycle
  // write reaches it, for anyone (404, as for a record that does not exist).
  if ((await outsideWorkforceIds(tx)).includes(employeeId)) throw new AppError(404, "NOT_FOUND", "Employee not found");
  return guardTarget(tx, actor, () => accessOfEmployeeLogin(tx, employeeId), action);
};

/**
 * Refuses (403) when the actor may not change this login's sessions, two-factor sign-in or roles because the person is a
 * protected administrator beyond the actor's authority.
 */
export const assertMayChangeUserAccount = (tx: Writer, actor: ProtectionActor, userId: string, action: string): Promise<void> =>
  guardTarget(tx, actor, () => accessOfUser(tx, userId), action);

/**
 * Display only — the record, roster and settings views ask "may the viewer change this person?", so a control is not shown
 * where the write would be refused. Every write checks again under the lock (the `assert…` functions above).
 */
export const mayChangeEmployeeAccount = async (db: Reader, actorUserId: string, employeeId: string, action = "change the record of"): Promise<boolean> => {
  if ((await outsideWorkforceIds(db)).includes(employeeId)) return false;
  const target = await accessOfEmployeeLogin(db, employeeId);
  if (target?.owner && target.userId !== actorUserId) return false;
  if (!target || !isProtectedAdministrator(target)) return true;
  const authority = await resolveRoleAdminAuthority(db, actorUserId);
  return administratorRefusal(authority, grantsOf(target), action) === null;
};

/**
 * The same refusal for a login's roles, when the caller has already read `authority` inside the role-administration lock
 * (`assignRole`, `revokeRole`, `changeUserRole`). An assignment or a revoke on a protected administrator needs the
 * authority over that administrator, not only over the role being given or taken.
 */
export const assertMayAdministerUserRoles = async (tx: Reader, authority: RoleAdminAuthority, userId: string, action: string): Promise<void> => {
  const target = await accessOfUser(tx, userId);
  if (!target) return;
  assertNotOwnerTarget(target, authority.actorUserId);
  const refusal = administratorRefusal(authority, grantsOf(target), action);
  if (refusal) throw new AppError(403, "FORBIDDEN", refusal);
};

/**
 * The logins — as user id → employee id (null when the login has no employee record) — of protected administrators the
 * actor may not change (`action` as above). One query over the role grants and the individual Allows for the common
 * case, then the effective access of the few who hold an administrative permission. Read in the caller's transaction.
 */
export const protectedUsersBeyondAuthority = async (tx: Reader, actorUserId: string, action: string): Promise<Map<string, string | null>> => {
  const holders = await tx.userRole.findMany({
    where: { role: { status: "active", grants: { some: { permission: { in: [...ADMINISTRATIVE_PERMISSIONS] }, scope: { not: "none" } } } } },
    select: { userId: true },
  });
  const allows = await tx.userPermissionOverride.findMany({
    where: { permission: { in: [...ADMINISTRATIVE_PERMISSIONS] }, effect: "allow", revokedAt: null },
    select: { userId: true },
  });
  // Decision OWN-1: the owner is beyond everyone but themselves, whatever roles they hold.
  const tenantId = getTenantContext()?.tenantId;
  const ownerId = tenantId ? await ownerUserIdOf(tx, tenantId) : null;
  const candidates = [...new Set([...holders, ...allows].map((row) => row.userId))].filter((id) => id !== ownerId);
  const administrators = await keepEffectiveHolders(tx, candidates, isProtectedAdministrator);
  const beyond = new Map<string, string | null>();
  if (ownerId && ownerId !== actorUserId) {
    const ownerUser = await tx.user.findUnique({ where: { id: ownerId }, select: { employeeId: true } });
    if (ownerUser) beyond.set(ownerId, ownerUser.employeeId);
  }
  if (administrators.length === 0) return beyond;

  const authority = await resolveRoleAdminAuthority(tx, actorUserId);
  const users = await tx.user.findMany({ where: { id: { in: administrators } }, select: { id: true, employeeId: true } });
  for (const user of users) {
    if (administratorRefusal(authority, grantsOf(await loadAccess(tx, user)), action)) beyond.set(user.id, user.employeeId);
  }
  return beyond;
};

/**
 * The employees — as employee ids — that a bulk run or a roster view must leave out because they are protected
 * administrators the actor may not change (`action` as above).
 */
export const protectedEmployeesBeyondAuthority = async (tx: Reader, actorUserId: string, action: string): Promise<Set<string>> => {
  const beyond = await protectedUsersBeyondAuthority(tx, actorUserId, action);
  return new Set([...beyond.values()].filter((employeeId): employeeId is string => employeeId !== null));
};

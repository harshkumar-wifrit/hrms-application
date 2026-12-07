// Individual user permissions (spec 78, RBAC-OVR-1): reading one person's inherited, overridden and effective
// permissions, saving Allow/Deny/Inherit changes, resetting to role defaults, the basic history, and the access-review
// actions on overrides.
//
// Every write runs in ONE tenant transaction, in this order (spec 78 §8.1):
//   1. refuse your own permissions (403) — nobody raises or edits their own access;
//   2. `lockRoleAdministration`, then the actor's authority is re-read from live grants (`role:manage`, Fix 09 09-6);
//   3. the actor needs a confirmed second factor while MFA enforcement is on (D-78-5);
//   4. the person is looked up through the tenant client (another tenant's id is a 404) and must not be disabled;
//   5. a protected administrator (holder of `role:manage`/`role:assign`) only by an actor who could revoke those roles;
//   6. the fingerprint must match the person's active overrides (409 on a stale drawer);
//   7. each change is checked against the eligibility policy, its target, and — for an Allow — the actor's own
//      effective reach (no escalation: nobody grants beyond what they hold, by placement, never by rank);
//   8. after the writes: segregation of duties across roles ∪ Allows, and open approvals still covered (D-78-3);
//   9. one audit row and the in-app notice, in the same transaction.
// The effective result is never computed here for authorisation: `loadAccess` → `buildAccess` is the only resolver.
import { createHash } from "node:crypto";
import {
  PERMISSION_DESCRIPTIONS,
  permissionCategory,
  UserStatus,
  type AccessReviewOverrideItem,
  type OverrideAllowScope,
  type OverrideEffect,
  type OverrideEndReason,
  type OverrideReviewInput,
  type PermissionScope,
  type PermissionTarget,
  type ResetUserPermissionsInput,
  type SaveUserPermissionsInput,
  type SaveUserPermissionsResponse,
  type UserPermissionHistoryResponse,
  type UserPermissionRow,
  type UserPermissionsResponse,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { loadAccess, resolveRoleAdminAuthority, type RoleAdminAuthority } from "../../lib/access/access.js";
import { isAllowEligible, isDenyEligible, overrideEligibility } from "../../lib/access/override-policy.js";
import { assertResponsibilitiesKept, captureResponsibilities } from "../../lib/access/override-responsibilities.js";
import { can, isPermission, PERMISSIONS, resolvedGrant, type Access, type Permission, type ResolvedGrant, type Scope } from "../../lib/access/rbac.js";
import { assertNotOwnerAccount, mayChangeOwnerAccount, OWNER_ACCOUNT_MESSAGE } from "../../lib/access/ownership.js";
import { administratorRefusal, assertMayManageRoles, assertUsersConflictFree, lockRoleAdministration } from "../../lib/access/role-guards.js";
import { canReachEmployee } from "../../lib/access/scope.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { assertActorHasFactorForAdministration, hasConfirmedFactor } from "../../lib/mfa/enforcement.js";
import { mfaPolicy } from "../../lib/mfa/policy.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { ACCESS_CONFIRM_ACTION } from "./access-review-service.js";
import { describeScopes } from "./role-labels.js";
import { describeOverrideChange, notifyPermissionChange } from "./user-permission-notice.js";

type Tx = TenantTransactionClient;
type Ctx = { tenantId: string; actorUserId: string };

export const SELF_PERMISSIONS_MESSAGE = "You can't change your own permissions. Ask another Super Admin to do it.";
export const STALE_PERMISSIONS_MESSAGE = "Someone else changed these permissions while you were editing. Reload them and try again.";
const DISABLED_MESSAGE = "This user is disabled, so their permissions can't be changed.";

const userNotFound = (): AppError => new AppError(404, "NOT_FOUND", "User not found");
const overrideNotFound = (): AppError => new AppError(404, "NOT_FOUND", "Individual permission not found");
const forbidden = (message: string): AppError => new AppError(403, "FORBIDDEN", message);
const invalid = (message: string, field = "changes"): AppError => new AppError(400, "VALIDATION_ERROR", message, field);

const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

type OverrideRow = {
  id: string;
  userId: string;
  permission: string;
  effect: OverrideEffect;
  scope: string | null;
  scopeEntityId: string | null;
  scopeBranchId: string | null;
  scopeDepartmentId: string | null;
  reason: string;
  createdBy: string;
  createdAt: Date;
  revokedAt: Date | null;
  revokedBy: string | null;
  revokeReason: string | null;
  endReason: string | null;
};

const OVERRIDE_SELECT = {
  id: true,
  userId: true,
  permission: true,
  effect: true,
  scope: true,
  scopeEntityId: true,
  scopeBranchId: true,
  scopeDepartmentId: true,
  reason: true,
  createdBy: true,
  createdAt: true,
  revokedAt: true,
  revokedBy: true,
  revokeReason: true,
  endReason: true,
} as const;

const PERSON_SELECT = { id: true, name: true, email: true, employee: { select: { name: true } } } as const;
type Person = { id: string; name: string | null; email: string; employee: { name: string } | null };
const nameOf = (person: Person): string => person.employee?.name ?? person.name ?? person.email;

const activeOverrides = async (tx: Pick<Tx, "userPermissionOverride">, userId: string): Promise<OverrideRow[]> =>
  (await tx.userPermissionOverride.findMany({ where: { userId, revokedAt: null }, select: OVERRIDE_SELECT, orderBy: { createdAt: "asc" } })) as OverrideRow[];

/** base64url SHA-256 of the person's active overrides — what a save must send back (the spec 48 pattern). */
export const overridesFingerprint = (rows: readonly Pick<OverrideRow, "id" | "permission" | "effect" | "scope" | "scopeEntityId" | "scopeBranchId" | "scopeDepartmentId">[]): string => {
  const canonical = [...rows]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((row) => [row.id, row.permission, row.effect, row.scope, row.scopeEntityId, row.scopeBranchId, row.scopeDepartmentId]);
  return createHash("sha256").update(JSON.stringify(canonical)).digest("base64url");
};

/** How one override reads in an audit diff: "inherit", "deny", "allow:self", "allow:branch:<id>". */
export const overrideState = (row: Pick<OverrideRow, "effect" | "scope" | "scopeEntityId" | "scopeBranchId" | "scopeDepartmentId"> | null | undefined): string => {
  if (!row) return "inherit";
  if (row.effect === "deny") return "deny";
  const target = row.scopeEntityId ?? row.scopeBranchId ?? row.scopeDepartmentId;
  return target ? `allow:${row.scope}:${target}` : `allow:${row.scope}`;
};

const targetOf = (row: Pick<OverrideRow, "scopeEntityId" | "scopeBranchId" | "scopeDepartmentId">): { kind: "entity" | "branch" | "department"; id: string } | null => {
  if (row.scopeEntityId) return { kind: "entity", id: row.scopeEntityId };
  if (row.scopeBranchId) return { kind: "branch", id: row.scopeBranchId };
  if (row.scopeDepartmentId) return { kind: "department", id: row.scopeDepartmentId };
  return null;
};

type TargetNames = { entity: Map<string, string>; branch: Map<string, string>; department: Map<string, string> };

const loadTargetNames = async (tx: Pick<Tx, "legalEntity" | "branch" | "department">, rows: readonly OverrideRow[]): Promise<TargetNames> => {
  const ids = (pick: (row: OverrideRow) => string | null): string[] => [...new Set(rows.map(pick).filter((id): id is string => id !== null))];
  const [entities, branches, departments] = await Promise.all([
    ids((row) => row.scopeEntityId).length ? tx.legalEntity.findMany({ where: { id: { in: ids((row) => row.scopeEntityId) } }, select: { id: true, name: true } }) : [],
    ids((row) => row.scopeBranchId).length ? tx.branch.findMany({ where: { id: { in: ids((row) => row.scopeBranchId) } }, select: { id: true, name: true } }) : [],
    ids((row) => row.scopeDepartmentId).length ? tx.department.findMany({ where: { id: { in: ids((row) => row.scopeDepartmentId) } }, select: { id: true, name: true } }) : [],
  ]);
  const map = (list: { id: string; name: string }[]) => new Map(list.map((item) => [item.id, item.name]));
  return { entity: map(entities), branch: map(branches), department: map(departments) };
};

const namedTarget = (row: OverrideRow, names: TargetNames): PermissionTarget | null => {
  const target = targetOf(row);
  return target ? { ...target, name: names[target.kind].get(target.id) ?? null } : null;
};

const TARGET_LABELS = { entity: "Legal entity", branch: "Branch", department: "Department" } as const;
const targetLabel = (target: PermissionTarget | null): string | null => (target ? `${TARGET_LABELS[target.kind]} · ${target.name ?? "Unknown"}` : null);

const loadNames = async (tx: Pick<Tx, "user">, ids: readonly string[]): Promise<Map<string, string>> => {
  const real = [...new Set(ids.filter((id) => id && id !== "system"))];
  const people = real.length ? ((await tx.user.findMany({ where: { id: { in: real } }, select: PERSON_SELECT })) as Person[]) : [];
  const names = new Map(people.map((person) => [person.id, nameOf(person)]));
  names.set("system", "System");
  return names;
};

// ─── Explaining one person's permissions (read only, never used to authorise) ──────────────────

const sameReach = (a: ResolvedGrant, b: ResolvedGrant): boolean => {
  const sorted = (values: readonly string[]) => [...values].sort().join("|");
  return (
    a.scope === b.scope &&
    a.team === b.team &&
    a.self === b.self &&
    a.masked === b.masked &&
    sorted(a.entityIds) === sorted(b.entityIds) &&
    sorted(a.branchIds) === sorted(b.branchIds) &&
    sorted(a.departmentIds) === sorted(b.departmentIds)
  );
};

export type PermissionSources = Map<string, { roleName: string; scope: PermissionScope; target: string | null }[]>;

/**
 * Per key: what the roles give (`roleAccess`, built WITHOUT overrides), the active override, the effective result
 * (`effective`, the real `loadAccess` result), what may be set, and whether the override changes anything today.
 */
export const explainPermissions = (input: {
  roleAccess: Access;
  effective: Access;
  overrides: readonly OverrideRow[];
  sources: PermissionSources;
  targetNames: TargetNames;
  names: ReadonlyMap<string, string>;
}): UserPermissionRow[] => {
  const byPermission = new Map(input.overrides.map((row) => [row.permission, row]));
  return PERMISSIONS.map((permission): UserPermissionRow => {
    const row = byPermission.get(permission) ?? null;
    const inherited = resolvedGrant(input.roleAccess, permission);
    const effective = resolvedGrant(input.effective, permission);
    return {
      permission,
      category: permissionCategory(permission),
      description: PERMISSION_DESCRIPTIONS[permission],
      inherited: { scope: inherited.scope, sources: input.sources.get(permission) ?? [] },
      override: row
        ? {
            id: row.id,
            effect: row.effect,
            scope: (row.scope as OverrideAllowScope | null) ?? null,
            target: namedTarget(row, input.targetNames),
            reason: row.reason,
            createdBy: input.names.get(row.createdBy) ?? "Unknown user",
            createdAt: row.createdAt.toISOString(),
          }
        : null,
      effective: { scope: can(input.effective, permission) },
      eligibility: overrideEligibility(permission),
      noEffect: row !== null && sameReach(inherited, effective),
    };
  });
};

type Subject = {
  id: string;
  name: string | null;
  email: string;
  status: string;
  role: string;
  employeeId: string | null;
  employee: { id: string; code: string; name: string } | null;
};

const SUBJECT_SELECT = {
  id: true,
  name: true,
  email: true,
  status: true,
  role: true,
  employeeId: true,
  employee: { select: { id: true, code: true, name: true } },
} as const;

const loadSubject = async (tx: Pick<Tx, "user">, userId: string): Promise<Subject> => {
  const subject = (await tx.user.findUnique({ where: { id: userId }, select: SUBJECT_SELECT })) as Subject | null;
  if (!subject) throw userNotFound();
  return subject;
};

/**
 * The EFFECTIVE grants of a person — roles plus eligible individual Allows, Denies removed — what makes them a protected
 * administrator (PLT-004). Read through the same resolver every request uses, so an Allow of role:assign counts too.
 */
const effectiveGrantsOf = async (tx: Pick<Tx, "user" | "userRole" | "roleGrant" | "userPermissionOverride" | "legalEntity" | "branch" | "tenant">, userId: string): Promise<{ permission: string; scope: string }[]> => {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, employeeId: true } });
  if (!user) return [];
  const access = await loadAccess(tx, user);
  return [...access.grants].map(([permission, grant]) => ({ permission, scope: grant.scope }));
};

/**
 * Decision D-78-4: someone who administers roles (holds `role:assign`, `role:manage` or `settings:manage`) may have their
 * individual permissions changed only by an actor who could take those roles away from them — the Fix 09 rule for disabling
 * them, applied through `administratorRefusal` (role-guards.ts), the one rule every protected-account check shares.
 */
export const protectedAdministratorRefusal = (authority: RoleAdminAuthority, heldGrants: readonly { permission: string; scope: string }[]): string | null =>
  administratorRefusal(authority, heldGrants, "change the permissions of");

/** Why the viewer may not edit this person's permissions, or null. Display only: every write checks again in the lock. */
const notEditableReason = async (tx: Tx, subject: Subject, actorUserId: string): Promise<string | null> => {
  if (subject.id === actorUserId) return "You can't change your own permissions.";
  if (subject.status === UserStatus.Disabled) return "This user is disabled.";
  const authority = await resolveRoleAdminAuthority(tx, actorUserId);
  if (!authority.canManageRoles) return "You don't have permission to manage roles.";
  if (!(await mayChangeOwnerAccount(tx, actorUserId, subject.id))) return OWNER_ACCOUNT_MESSAGE;
  const refusal = protectedAdministratorRefusal(authority, await effectiveGrantsOf(tx, subject.id));
  if (refusal) return refusal;
  if (mfaPolicy.enforceRequired && !(await hasConfirmedFactor(tx, actorUserId))) return "Set up two-factor authentication to change permissions.";
  return null;
};

const buildView = async (tx: Tx, userId: string, actorUserId: string): Promise<UserPermissionsResponse> => {
  const subject = await loadSubject(tx, userId);
  const overrides = await activeOverrides(tx, userId);
  const assignments = await tx.userRole.findMany({
    where: { userId },
    select: {
      id: true,
      scopeEntityId: true,
      scopeBranchId: true,
      scopeDepartmentId: true,
      role: { select: { name: true, status: true, grants: { select: { permission: true, scope: true } } } },
    },
  });
  const scopeLabels = await describeScopes(assignments, tx);

  const sources: PermissionSources = new Map();
  for (const assignment of assignments) {
    if (assignment.role.status !== "active") continue;
    for (const grant of assignment.role.grants) {
      if (grant.scope === "none" || !isPermission(grant.permission)) continue;
      const list = sources.get(grant.permission) ?? [];
      list.push({ roleName: assignment.role.name, scope: grant.scope as PermissionScope, target: scopeLabels.get(assignment.id) ?? null });
      sources.set(grant.permission, list);
    }
  }

  const person = { id: subject.id, employeeId: subject.employeeId };
  const [roleAccess, effective, targetNames, names, entities, branches, departments, editBlock] = await Promise.all([
    loadAccess(tx, person, { overrides: false }),
    loadAccess(tx, person),
    loadTargetNames(tx, overrides),
    loadNames(tx, overrides.map((row) => row.createdBy)),
    tx.legalEntity.findMany({ where: { status: "active" }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    tx.branch.findMany({ where: { status: "active" }, orderBy: { name: "asc" }, select: { id: true, name: true, legalEntityId: true } }),
    tx.department.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    notEditableReason(tx, subject, actorUserId),
  ]);

  return {
    user: {
      id: subject.id,
      name: subject.employee?.name ?? subject.name ?? subject.email,
      email: subject.email,
      status: subject.status,
      role: subject.role,
      employee: subject.employee,
    },
    roles: assignments
      .filter((assignment) => assignment.role.status === "active")
      .map((assignment) => ({ id: assignment.id, roleName: assignment.role.name, scope: scopeLabels.get(assignment.id) ?? null })),
    permissions: explainPermissions({ roleAccess, effective, overrides, sources, targetNames, names }),
    targets: { entities, branches, departments },
    fingerprint: overridesFingerprint(overrides),
    editable: editBlock === null,
    notEditableReason: editBlock,
  };
};

/** GET /users/:id/permissions. Another tenant's user is a 404 (tenant client + RLS). */
export const getUserPermissions = (userId: string, ctx: Ctx): Promise<UserPermissionsResponse> =>
  tenantTransaction((tx) => buildView(tx, userId, ctx.actorUserId));

// ─── Writes ──────────────────────────────────────────────────────────────────────────────────────

type Guarded = { subject: Subject; actorAccess: Access };

/** Steps 2–5 of the header: lock, live authority, MFA, subject, protected administrator. */
const guardWrite = async (tx: Tx, userId: string, ctx: Ctx): Promise<Guarded> => {
  await lockRoleAdministration(tx, ctx.tenantId);
  const authority = await resolveRoleAdminAuthority(tx, ctx.actorUserId);
  assertMayManageRoles(authority);
  await assertActorHasFactorForAdministration(tx, ctx.actorUserId);

  const subject = await loadSubject(tx, userId);
  if (subject.status === UserStatus.Disabled) throw new AppError(409, "CONFLICT", DISABLED_MESSAGE);
  // Decision OWN-1: nobody but the owner changes the owner's individual permissions (and the owner's own are refused above).
  await assertNotOwnerAccount(tx, ctx.actorUserId, userId);
  const refusal = protectedAdministratorRefusal(authority, await effectiveGrantsOf(tx, userId));
  if (refusal) throw forbidden(refusal);

  const actor = await tx.user.findUnique({ where: { id: ctx.actorUserId }, select: { id: true, employeeId: true } });
  if (!actor) throw forbidden("You don't have permission to manage roles.");
  return { subject, actorAccess: await loadAccess(tx, actor) };
};

const assertFresh = (rows: readonly OverrideRow[], fingerprint: string): void => {
  if (overridesFingerprint(rows) !== fingerprint) throw new AppError(409, "CONFLICT", STALE_PERMISSIONS_MESSAGE);
};

type AllowTarget = { scope: Scope; scopeEntityId: string | null; scopeBranchId: string | null; scopeDepartmentId: string | null; legalEntityOfBranch: string | null };

/** The Allow's target must be one of this company's ACTIVE places (the tenant client turns another tenant's id into null). */
const resolveAllowTarget = async (tx: Tx, permission: string, scope: OverrideAllowScope, targetId: string | null, subject: Subject): Promise<AllowTarget> => {
  const base: AllowTarget = { scope, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null, legalEntityOfBranch: null };
  if (scope === "entity") {
    const entity = targetId ? await tx.legalEntity.findUnique({ where: { id: targetId }, select: { id: true, status: true } }) : null;
    if (!entity || entity.status !== "active") throw invalid(`Choose an active legal entity from your company for ${permission}`, "targetId");
    return { ...base, scopeEntityId: entity.id };
  }
  if (scope === "branch") {
    const branch = targetId ? await tx.branch.findUnique({ where: { id: targetId }, select: { id: true, status: true, legalEntityId: true } }) : null;
    if (!branch || branch.status !== "active") throw invalid(`Choose an active branch from your company for ${permission}`, "targetId");
    return { ...base, scopeBranchId: branch.id, legalEntityOfBranch: branch.legalEntityId };
  }
  if (scope === "department") {
    const department = targetId ? await tx.department.findUnique({ where: { id: targetId }, select: { id: true } }) : null;
    if (!department) throw invalid(`Choose a department from your company for ${permission}`, "targetId");
    return { ...base, scopeDepartmentId: department.id };
  }
  if ((scope === "team" || scope === "self") && !subject.employeeId) {
    throw invalid(`${permission} at ${scope === "team" ? "Team" : "Self"} needs the user to be linked to an employee record`, "scope");
  }
  return base;
};

/**
 * Escalation guard (spec 78 §8.2): the actor's own EFFECTIVE access, re-read inside the lock, must cover the Allow —
 * judged from real placement, never from a scope's rank. A branch is covered by the same branch or by its legal
 * entity (the only containment the schema expresses); departments are not nested in anything.
 */
export const actorCoversAllow = async (
  tx: Pick<Tx, "employee" | "reportingLine" | "tenant">,
  actorAccess: Access,
  permission: Permission,
  target: AllowTarget,
  subject: Pick<Subject, "employeeId">,
): Promise<boolean> => {
  const grant = resolvedGrant(actorAccess, permission);
  if (grant.scope === "none") return false;
  if (grant.scope === "all") return true;
  switch (target.scope) {
    case "entity":
      return Boolean(target.scopeEntityId && grant.entityIds.includes(target.scopeEntityId));
    case "branch":
      return Boolean(
        target.scopeBranchId &&
          (grant.branchIds.includes(target.scopeBranchId) || (target.legalEntityOfBranch !== null && grant.entityIds.includes(target.legalEntityOfBranch))),
      );
    case "department":
      return Boolean(target.scopeDepartmentId && grant.departmentIds.includes(target.scopeDepartmentId));
    case "self":
      return subject.employeeId ? canReachEmployee(tx, actorAccess, permission, subject.employeeId) : false;
    default:
      // `all` needs `all` (handled above); `team` follows a reporting chain that changes over time, so only `all` covers it.
      return false;
  }
};

const revoke = async (tx: Tx, row: OverrideRow, actorUserId: string, endReason: OverrideEndReason, reason: string, now: Date): Promise<void> => {
  await tx.userPermissionOverride.update({
    where: { id: row.id },
    data: { revokedAt: now, revokedBy: actorUserId, revokeReason: reason, endReason },
  });
};

/** PUT /users/:id/permissions — a batch of Inherit/Allow/Deny changes, one reason, all or nothing. */
export const saveUserPermissions = async (userId: string, input: SaveUserPermissionsInput, ctx: Ctx): Promise<SaveUserPermissionsResponse> => {
  if (userId === ctx.actorUserId) throw forbidden(SELF_PERMISSIONS_MESSAGE);

  try {
    return await tenantTransaction(async (tx) => {
      const { subject, actorAccess } = await guardWrite(tx, userId, ctx);
      const current = await activeOverrides(tx, userId);
      assertFresh(current, input.fingerprint);
      const byPermission = new Map(current.map((row) => [row.permission, row]));

      // Validate everything before writing anything: one bad change refuses the whole batch.
      type Planned = { permission: Permission; existing: OverrideRow | undefined; next: { effect: OverrideEffect; target: AllowTarget | null } | null };
      const planned: Planned[] = [];
      for (const change of input.changes) {
        if (!isPermission(change.permission)) throw invalid(`Unknown permission: ${change.permission}`);
        const permission = change.permission;
        const existing = byPermission.get(permission);
        const eligibility = overrideEligibility(permission);

        if (change.mode === "inherit") {
          if (existing) planned.push({ permission, existing, next: null });
          continue;
        }
        if (change.mode === "deny") {
          if (!isDenyEligible(permission)) throw invalid(eligibility.lockedReason ?? `${permission} cannot be denied per person; it can only be allowed.`);
          if (existing?.effect !== "deny") planned.push({ permission, existing, next: { effect: "deny", target: null } });
          continue;
        }
        // allow
        const scope = change.scope!;
        if (!isAllowEligible(permission, scope)) {
          throw invalid(
            eligibility.lockedReason ??
              (eligibility.allow ? `${permission} cannot be allowed at that scope. Choose one of: ${eligibility.allowScopes.join(", ")}.` : `${permission} cannot be allowed per person; it can only be denied.`),
          );
        }
        const target = await resolveAllowTarget(tx, permission, scope, change.targetId, subject);
        if (!(await actorCoversAllow(tx, actorAccess, permission, target, subject))) {
          throw forbidden(`You can't allow ${permission} beyond what you can do yourself.`);
        }
        const unchanged =
          existing?.effect === "allow" &&
          existing.scope === scope &&
          existing.scopeEntityId === target.scopeEntityId &&
          existing.scopeBranchId === target.scopeBranchId &&
          existing.scopeDepartmentId === target.scopeDepartmentId;
        if (!unchanged) planned.push({ permission, existing, next: { effect: "allow", target } });
      }

      if (planned.length === 0) return { ...(await buildView(tx, userId, ctx.actorUserId)), notified: false };

      const snapshot = await captureResponsibilities(tx, ctx.tenantId, [userId]);
      const now = new Date();
      const diff: AuditDiff = {};
      const phrases: string[] = [];
      for (const { permission, existing, next } of planned) {
        if (existing) await revoke(tx, existing, ctx.actorUserId, next ? "changed" : "revoked", input.reason, now);
        if (next) {
          await tx.userPermissionOverride.create({
            data: {
              tenantId: ctx.tenantId,
              userId,
              permission,
              effect: next.effect,
              scope: next.target?.scope ?? null,
              scopeEntityId: next.target?.scopeEntityId ?? null,
              scopeBranchId: next.target?.scopeBranchId ?? null,
              scopeDepartmentId: next.target?.scopeDepartmentId ?? null,
              reason: input.reason,
              createdBy: ctx.actorUserId,
            },
          });
        }
        diff[permission] = { from: overrideState(existing), to: next ? overrideState({ effect: next.effect, ...(next.target ?? { scope: null, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null }) }) : "inherit" };
        phrases.push(describeOverrideChange(permission, next ? { effect: next.effect, scope: next.target?.scope ?? null } : null));
      }

      // After the writes, in the same transaction: segregation of duties over roles ∪ Allows (a Deny never cures a
      // conflict), then nobody's open approvals left without an eligible approver. Either refusal rolls everything back.
      await assertUsersConflictFree(tx, [userId]);
      await assertResponsibilitiesKept(tx, snapshot);

      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "user_permission.update",
        recordType: "User",
        recordId: userId,
        diff,
        reason: input.reason,
      });
      const notified = await notifyPermissionChange(tx, {
        tenantId: ctx.tenantId,
        userId,
        actorUserId: ctx.actorUserId,
        summary: `Your individual permissions were changed: ${phrases.join("; ")}.`,
      });

      return { ...(await buildView(tx, userId, ctx.actorUserId)), notified };
    });
  } catch (err) {
    // The lock serialises writers, so this only fires on a writer that bypassed it; still never a 500.
    if (isUniqueViolation(err)) throw new AppError(409, "CONFLICT", STALE_PERMISSIONS_MESSAGE);
    throw err;
  }
};

/** POST /users/:id/permissions/reset — every active override revoked (history kept), back to the role defaults. */
export const resetUserPermissions = async (userId: string, input: ResetUserPermissionsInput, ctx: Ctx): Promise<SaveUserPermissionsResponse> => {
  if (userId === ctx.actorUserId) throw forbidden(SELF_PERMISSIONS_MESSAGE);

  return tenantTransaction(async (tx) => {
    await guardWrite(tx, userId, ctx);
    const current = await activeOverrides(tx, userId);
    assertFresh(current, input.fingerprint);
    if (current.length === 0) return { ...(await buildView(tx, userId, ctx.actorUserId)), notified: false };

    const snapshot = await captureResponsibilities(tx, ctx.tenantId, [userId]);
    const now = new Date();
    const diff: AuditDiff = {};
    for (const row of current) {
      await revoke(tx, row, ctx.actorUserId, "reset", input.reason, now);
      diff[row.permission] = { from: overrideState(row), to: "inherit" };
    }
    await assertResponsibilitiesKept(tx, snapshot);

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "user_permission.reset",
      recordType: "User",
      recordId: userId,
      diff,
      reason: input.reason,
    });
    const notified = await notifyPermissionChange(tx, {
      tenantId: ctx.tenantId,
      userId,
      actorUserId: ctx.actorUserId,
      summary: "Your individual permissions were reset: you now have exactly what your roles give you.",
    });
    return { ...(await buildView(tx, userId, ctx.actorUserId)), notified };
  });
};

/** GET /users/:id/permissions/history — every override row of the person, newest first (P0: a basic list). */
export const getUserPermissionHistory = (userId: string): Promise<UserPermissionHistoryResponse> =>
  tenantTransaction(async (tx) => {
    await loadSubject(tx, userId);
    const rows = (await tx.userPermissionOverride.findMany({
      where: { userId },
      select: OVERRIDE_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 200,
    })) as OverrideRow[];
    const [targetNames, names] = await Promise.all([
      loadTargetNames(tx, rows),
      loadNames(tx, rows.flatMap((row) => [row.createdBy, row.revokedBy ?? ""])),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        permission: row.permission,
        effect: row.effect,
        scope: (row.scope as OverrideAllowScope | null) ?? null,
        target: namedTarget(row, targetNames),
        reason: row.reason,
        createdBy: names.get(row.createdBy) ?? "Unknown user",
        createdAt: row.createdAt.toISOString(),
        revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
        revokedBy: row.revokedBy ? (names.get(row.revokedBy) ?? "Unknown user") : null,
        revokeReason: row.revokeReason,
        endReason: (row.endReason as OverrideEndReason | null) ?? null,
      })),
    };
  });

// ─── Access review (PRD §7 rule 7, spec 78 §13) ──────────────────────────────────────────────────

/**
 * Every ACTIVE individual override — Allows and Denies alike, of any key — of a login that can still sign in. RBAC-OVR-1
 * (PRD §7 rule 7, extended): "Active overrides are listed in the access review and can be confirmed or revoked." Each
 * one is an exception to the role model, so none is left out of review (the spec 78 §13 draft had listed only Denies of
 * sensitive keys; the approved amendment wins).
 */
export const listOverrideReviewItems = async (): Promise<AccessReviewOverrideItem[]> => {
  const reviewed = (await tenantPrisma.userPermissionOverride.findMany({
    where: { revokedAt: null, user: { status: { not: "disabled" } } },
    select: OVERRIDE_SELECT,
  })) as OverrideRow[];
  if (reviewed.length === 0) return [];

  const confirmations = await tenantPrisma.auditLog.findMany({
    where: { action: ACCESS_CONFIRM_ACTION, recordType: "UserPermissionOverride", recordId: { in: reviewed.map((row) => row.id) } },
    orderBy: { createdAt: "desc" },
    select: { recordId: true, actorUserId: true, createdAt: true },
  });
  const latest = new Map<string, { at: Date; by: string }>();
  for (const row of confirmations) if (!latest.has(row.recordId)) latest.set(row.recordId, { at: row.createdAt, by: row.actorUserId });

  const people = (await tenantPrisma.user.findMany({ where: { id: { in: [...new Set(reviewed.map((row) => row.userId))] } }, select: PERSON_SELECT })) as Person[];
  const subjects = new Map(people.map((person) => [person.id, person]));
  const [targetNames, names] = await Promise.all([
    loadTargetNames(tenantPrisma, reviewed),
    loadNames(tenantPrisma, [...reviewed.map((row) => row.createdBy), ...confirmations.map((row) => row.actorUserId)]),
  ]);

  return reviewed
    .map((row): AccessReviewOverrideItem => {
      const subject = subjects.get(row.userId);
      const confirmed = latest.get(row.id);
      return {
        id: row.id,
        userId: row.userId,
        userName: subject ? nameOf(subject) : "Unknown user",
        userEmail: subject?.email ?? "",
        permission: row.permission,
        effect: row.effect,
        scope: (row.scope as OverrideAllowScope | null) ?? null,
        target: targetLabel(namedTarget(row, targetNames)),
        reason: row.reason,
        createdBy: names.get(row.createdBy) ?? "Unknown user",
        createdAt: row.createdAt.toISOString(),
        lastConfirmedAt: confirmed ? confirmed.at.toISOString() : null,
        lastConfirmedBy: confirmed ? (names.get(confirmed.by) ?? "Unknown user") : null,
      };
    })
    .sort(
      (a, b) =>
        (a.lastConfirmedAt ?? "").localeCompare(b.lastConfirmedAt ?? "") ||
        a.userName.localeCompare(b.userName, undefined, { sensitivity: "base" }) ||
        a.permission.localeCompare(b.permission),
    );
};

const findActiveOverride = async (tx: Tx, overrideId: string): Promise<OverrideRow> => {
  const row = (await tx.userPermissionOverride.findUnique({ where: { id: overrideId }, select: OVERRIDE_SELECT })) as OverrideRow | null;
  if (!row || row.revokedAt) throw overrideNotFound();
  return row;
};

/** "Still right": one `access_review.confirm` audit row on the override. Not your own; `role:manage` re-read in the lock. */
export const confirmOverride = async (overrideId: string, input: OverrideReviewInput, ctx: Ctx): Promise<void> => {
  await tenantTransaction(async (tx) => {
    await lockRoleAdministration(tx, ctx.tenantId);
    assertMayManageRoles(await resolveRoleAdminAuthority(tx, ctx.actorUserId));
    const row = await findActiveOverride(tx, overrideId);
    if (row.userId === ctx.actorUserId) throw forbidden("You can't confirm your own access. Ask another Super Admin to review it.");
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: ACCESS_CONFIRM_ACTION,
      recordType: "UserPermissionOverride",
      recordId: row.id,
      reason: input.reason,
    });
  });
};

/** Revoke one override from the access review: the save path's guards, end reason `access_review`, history kept. */
export const revokeOverride = async (overrideId: string, input: OverrideReviewInput, ctx: Ctx): Promise<void> => {
  await tenantTransaction(async (tx) => {
    const preview = await findActiveOverride(tx, overrideId);
    if (preview.userId === ctx.actorUserId) throw forbidden(SELF_PERMISSIONS_MESSAGE);
    await guardWrite(tx, preview.userId, ctx);
    const row = await findActiveOverride(tx, overrideId); // re-read inside the lock

    const snapshot = await captureResponsibilities(tx, ctx.tenantId, [row.userId]);
    await revoke(tx, row, ctx.actorUserId, "access_review", input.reason, new Date());
    await assertResponsibilitiesKept(tx, snapshot);

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "user_permission.revoke",
      recordType: "UserPermissionOverride",
      recordId: row.id,
      diff: { [row.permission]: { from: overrideState(row), to: "inherit" } },
      reason: input.reason,
    });
    await notifyPermissionChange(tx, {
      tenantId: ctx.tenantId,
      userId: row.userId,
      actorUserId: ctx.actorUserId,
      summary: `An individual permission was removed in the access review: ${describeOverrideChange(row.permission, null)}.`,
    });
  });
};

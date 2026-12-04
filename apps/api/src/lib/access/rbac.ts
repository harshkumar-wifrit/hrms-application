// Permission keys, scopes and the resolved `Access` a request runs with (spec 25, decision PRD-3).
//
// What a user may do is NOT a function of `User.role` any more. It is the union of the roles they hold
// (`UserRole` rows → `RoleGrant` rows), loaded from the database on every request by `lib/access/access.ts`.
// The defaults each tenant starts with live in one place, `role-templates.ts`. This file is the pure
// half: the vocabulary and the maths of combining grants — no database, no Express.

import { PERMISSION_KEYS, type PermissionKey } from "@hrms/shared";

// The list itself lives in `packages/shared` (spec 26a) so the web can type `/me`'s `permissions` field
// against the same keys — this is the only place in the API that names it, everything else imports `Permission`.
export const PERMISSIONS = PERMISSION_KEYS;
export type Permission = PermissionKey;

/**
 * Keys that exist so a segregation-of-duties rule can name them, but that no role template holds and no route
 * enforces yet — their feature (payroll, bank details) is not built. A tenant can already build a custom role
 * around them. When the feature lands its template gets the grant and the key leaves this list.
 *
 * `field:disciplinary:write` (spec 27) is reserved for the same reason: nothing holds disciplinary notes yet, so no
 * template writes them. `field:salary:write`/`field:bank:write` are held by Payroll Admin, and
 * `field:statutory_id:write`/`field:medical:write` by HR Admin since spec 34 gave the employee record those sections.
 */
export const RESERVED_PERMISSIONS = [
  "payroll:approve",
  "bank_change:create",
  "bank_change:approve",
  "field:disciplinary:write",
] as const satisfies readonly Permission[];

export const isPermission = (value: string): value is Permission => (PERMISSIONS as readonly string[]).includes(value);

export const SCOPES = ["all", "entity", "branch", "department", "team", "self", "masked", "none"] as const;
export type Scope = (typeof SCOPES)[number];

/**
 * Scopes whose reach is a target chosen when the role is assigned (`UserRole.scopeEntityId` / `…BranchId` /
 * `…DepartmentId`). A role holding any grant at one of these must be assigned with a target.
 */
export const TARGETED_SCOPES = ["entity", "branch", "department"] as const satisfies readonly Scope[];
export type TargetedScope = (typeof TARGETED_SCOPES)[number];

export const isTargetedScope = (scope: Scope): scope is TargetedScope => (TARGETED_SCOPES as readonly Scope[]).includes(scope);

// Only used to name the "widest" scope of a union. The kinds are not strictly nested (a department does
// not sit inside a branch), so what a user can actually reach is computed from every contribution in
// `ResolvedGrant`, never from this rank alone. `masked` ranks just above `none`: it is narrower than every
// real scope (seeing a masked value is less than seeing it in full), so a role holding, say, `self` and
// `masked` on the same permission is recorded as `self` — the wider, unmasked grant wins the union.
const SCOPE_RANK: Record<Scope, number> = { all: 7, entity: 6, branch: 5, department: 4, team: 3, self: 2, masked: 1, none: 0 };

export const widerScope = (a: Scope, b: Scope): Scope => (SCOPE_RANK[b] > SCOPE_RANK[a] ? b : a);

/** One role assignment as the resolver needs it. Built from `UserRole` + its role's grants. */
export type AccessAssignment = {
  roleStatus: "active" | "inactive";
  grants: readonly { permission: string; scope: Scope }[];
  scopeEntityId: string | null;
  scopeBranchId: string | null;
  scopeDepartmentId: string | null;
};

/** What one permission reaches for one user, across every role they hold. */
export type ResolvedGrant = {
  /** The widest scope any role gives — the label; reach is the fields below. */
  scope: Scope;
  /** Some role gives `team` (the live reporting chain). */
  team: boolean;
  /** Some role gives `self`. */
  self: boolean;
  /**
   * Some role gives `masked`: the holder sees that the protected values exist, redacted, on every record the same
   * permission's read path reaches (the Auditor's personal profile, spec 42 D3a). Kept as a flag, not only as the
   * label, because a wider role on the same permission (`self`) would otherwise hide it in the union.
   */
  masked: boolean;
  entityIds: readonly string[];
  branchIds: readonly string[];
  departmentIds: readonly string[];
};

const NO_GRANT: ResolvedGrant = { scope: "none", team: false, self: false, masked: false, entityIds: [], branchIds: [], departmentIds: [] };

/** A user's effective access for one request. Plain data, so it is trivial to test. */
export type Access = {
  userId: string;
  /** The HR record behind the login — `team` and `self` are anchored on it. */
  employeeId: string | null;
  grants: ReadonlyMap<Permission, ResolvedGrant>;
};

type Accumulator = { scope: Scope; team: boolean; self: boolean; masked: boolean; entityIds: Set<string>; branchIds: Set<string>; departmentIds: Set<string> };

/**
 * Union of every assignment (PRD §7 rule 8): for each permission the widest scope, plus every target and
 * kind that contributed. An inactive role contributes nothing. A grant at a targeted scope on an
 * assignment that carries no target also contributes nothing — it fails closed rather than widening to
 * everyone. Unknown permission keys (a key a later spec retires) are ignored.
 */
export const buildAccess = (input: { userId: string; employeeId: string | null; assignments: readonly AccessAssignment[] }): Access => {
  const merged = new Map<Permission, Accumulator>();

  for (const assignment of input.assignments) {
    if (assignment.roleStatus !== "active") continue;

    for (const { permission, scope } of assignment.grants) {
      if (!isPermission(permission) || scope === "none") continue;

      const entry =
        merged.get(permission) ??
        ({ scope: "none", team: false, self: false, masked: false, entityIds: new Set(), branchIds: new Set(), departmentIds: new Set() } satisfies Accumulator);

      if (isTargetedScope(scope)) {
        // The target is whichever one the assignment carries; the grant's own kind only says "targeted".
        const { scopeEntityId, scopeBranchId, scopeDepartmentId } = assignment;
        if (!scopeEntityId && !scopeBranchId && !scopeDepartmentId) continue;
        if (scopeEntityId) entry.entityIds.add(scopeEntityId);
        if (scopeBranchId) entry.branchIds.add(scopeBranchId);
        if (scopeDepartmentId) entry.departmentIds.add(scopeDepartmentId);
      }
      if (scope === "team") entry.team = true;
      if (scope === "self") entry.self = true;
      if (scope === "masked") entry.masked = true;

      entry.scope = widerScope(entry.scope, scope);
      merged.set(permission, entry);
    }
  }

  const grants = new Map<Permission, ResolvedGrant>();
  for (const [permission, entry] of merged) {
    grants.set(permission, {
      scope: entry.scope,
      team: entry.team,
      self: entry.self,
      masked: entry.masked,
      entityIds: [...entry.entityIds],
      branchIds: [...entry.branchIds],
      departmentIds: [...entry.departmentIds],
    });
  }
  return { userId: input.userId, employeeId: input.employeeId, grants };
};

/** The widest scope the user holds for `permission`, or "none". */
export const can = (access: Access, permission: Permission): Scope => access.grants.get(permission)?.scope ?? "none";

/** For callers that only need yes/no. */
export const hasPermission = (access: Access, permission: Permission): boolean => can(access, permission) !== "none";

export const resolvedGrant = (access: Access, permission: Permission): ResolvedGrant => access.grants.get(permission) ?? NO_GRANT;

/** `/me`'s `permissions` field (spec 26a): every permission above `none`, at exactly the scope `can` returns. */
export const permissionsOf = (access: Access): Partial<Record<Permission, Scope>> => {
  const result: Partial<Record<Permission, Scope>> = {};
  for (const permission of PERMISSIONS) {
    const scope = can(access, permission);
    if (scope !== "none") result[permission] = scope;
  }
  return result;
};

// Builds an `Access` for unit tests without a database: the same `buildAccess` the server uses, fed one
// assignment (or several) written inline.
import { buildAccess, type Access, type AccessAssignment, type Permission, type Scope } from "../lib/access/rbac.js";

type GrantMap = Partial<Record<Permission, Scope>>;

export type Targets = { entityId?: string; branchId?: string; departmentId?: string };

/** One active role holding exactly these grants, optionally narrowed to a target. */
export const assignment = (grants: GrantMap, targets: Targets = {}): AccessAssignment => ({
  roleStatus: "active",
  grants: (Object.entries(grants) as [Permission, Scope][]).map(([permission, scope]) => ({ permission, scope })),
  scopeEntityId: targets.entityId ?? null,
  scopeBranchId: targets.branchId ?? null,
  scopeDepartmentId: targets.departmentId ?? null,
});

export const accessFrom = (assignments: readonly AccessAssignment[], options: { userId?: string; employeeId?: string | null } = {}): Access =>
  buildAccess({
    userId: options.userId ?? "u1",
    employeeId: options.employeeId === undefined ? "emp-self" : options.employeeId,
    assignments,
  });

/** Shorthand for the common case: one role, these grants. */
export const accessWith = (grants: GrantMap, options: { userId?: string; employeeId?: string | null } & Targets = {}): Access =>
  accessFrom([assignment(grants, options)], options);

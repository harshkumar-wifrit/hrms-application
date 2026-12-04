// Who may do what with an employee's documents (spec 36, DOC-001 "per-document access rules"; PRD §7, §11).
//
//   - `document:view` / `document:upload` / `document:manage` must reach the employee. Reaching them only as `self`
//     (the employee role) opens their own documents of the types marked `employeeCanView` / `employeeCanUpload`.
//   - A sensitive type (medical, disciplinary) also needs that field group: to see one, `field:<group>:read` in full —
//     a role grant that reaches the employee, or an unexpired field grant (masked is not enough: a file has no masked
//     form); to upload one, `field:<group>:write` from a role (a field grant lifts reads only, spec 27).
//   - Anything the viewer may not see does not exist for them: the routes answer 404, never 403.
import type { FieldGroup } from "@hrms/shared";
import { resolvedGrant, type Access, type Permission, type ResolvedGrant } from "../../lib/access/rbac.js";
import { canReachEmployee } from "../../lib/access/scope.js";
import { resolveFieldAccessLevel } from "../../lib/field-protection/field-protection.js";
import type { TenantTransactionClient } from "../../lib/tenant-scope.js";

export type ReachReader = Pick<TenantTransactionClient, "employee" | "reportingLine" | "tenant">;

/** How a permission reaches one employee: `broad` through a role scope wider than `self`, `self` as their own record. */
export type Reach = { broad: boolean; self: boolean };

export const reachesAtAll = (reach: Reach): boolean => reach.broad || reach.self;

/** `access` with `permission`'s `self` taken out, so what is left is only the reach a role gives over other people. */
export const withoutSelf = (access: Access, permission: Permission): Access => {
  const grant = access.grants.get(permission);
  if (!grant?.self) return access;
  const grants = new Map(access.grants);
  const rest: ResolvedGrant = { ...grant, self: false, scope: grant.scope === "self" ? "none" : grant.scope };
  grants.set(permission, rest);
  return { ...access, grants };
};

export const reachOf = async (db: ReachReader, access: Access, permission: Permission, employeeId: string): Promise<Reach> => {
  const grant = resolvedGrant(access, permission);
  if (grant.scope === "none") return { broad: false, self: false };
  const self = grant.self && access.employeeId === employeeId;
  const broad = await canReachEmployee(db, withoutSelf(access, permission), permission, employeeId);
  return { broad, self };
};

export type TypeRule = {
  sensitiveGroup: FieldGroup | null;
  employeeCanView: boolean;
  employeeCanUpload: boolean;
};

/** Field-group access to one employee, worked out once per request and reused for every document. */
export type SensitiveAccess = { read: ReadonlySet<FieldGroup>; write: ReadonlySet<FieldGroup> };

const SENSITIVE_GROUPS = ["medical", "disciplinary"] as const satisfies readonly FieldGroup[];

export const sensitiveAccessFor = async (
  db: ReachReader,
  access: Access,
  activeGrants: ReadonlySet<FieldGroup>,
  employeeId: string,
): Promise<SensitiveAccess> => {
  const read = new Set<FieldGroup>();
  const write = new Set<FieldGroup>();
  for (const group of SENSITIVE_GROUPS) {
    const readPermission = `field:${group}:read` as const;
    const hasGrant = activeGrants.has(group);
    const level = resolveFieldAccessLevel(resolvedGrant(access, readPermission).scope, hasGrant);
    if (hasGrant || (level === "full" && (await canReachEmployee(db, access, readPermission, employeeId)))) read.add(group);
    const writePermission = `field:${group}:write` as const;
    if (resolvedGrant(access, writePermission).scope !== "none" && (await canReachEmployee(db, access, writePermission, employeeId))) write.add(group);
  }
  return { read, write };
};

/** Whether a viewer who reaches the employee as `reach` (under `document:view`) sees documents of this type. */
export const canSeeType = (reach: Reach, type: TypeRule, sensitive: SensitiveAccess): boolean => {
  if (type.sensitiveGroup && !sensitive.read.has(type.sensitiveGroup)) return false;
  if (reach.broad) return true;
  return reach.self && type.employeeCanView;
};

/** Whether an uploader who reaches the employee as `reach` (under `document:upload`) may add a document of this type. */
export const canUploadType = (reach: Reach, type: TypeRule, sensitive: SensitiveAccess): boolean => {
  if (type.sensitiveGroup && !sensitive.write.has(type.sensitiveGroup)) return false;
  if (reach.broad) return true;
  return reach.self && type.employeeCanUpload;
};

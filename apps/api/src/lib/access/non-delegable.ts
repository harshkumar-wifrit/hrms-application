// Permissions that can never be delegated (PRD §7 rule 4: "Role administration, payroll approval by the preparer and
// audit-log access cannot be delegated"). Spec 38 builds delegation and refuses any delegation whose permission is on
// this list. It lives here, next to the permission keys it names, so a new key in one of these families is a
// decision made in one place.
//
//   - role administration: `role:manage`, `role:assign` — a delegate must not be able to widen anyone's access;
//   - payroll approval: `payroll:approve` — the approval half of segregation of duties, which the preparer must not
//     lend to someone else (reserved until payroll exists, listed now so it ships non-delegable);
//   - audit-log access: every `audit:*` key.
import { PERMISSION_KEYS, type PermissionKey } from "@hrms/shared";

export const NON_DELEGABLE_PERMISSIONS: readonly PermissionKey[] = ["role:manage", "role:assign", "payroll:approve", "audit:read", "audit:export"];

export const isDelegable = (permission: string): boolean => !(NON_DELEGABLE_PERMISSIONS as readonly string[]).includes(permission);

/** Every audit key the permission list has — the unit test compares this to `NON_DELEGABLE_PERMISSIONS`, so a new `audit:*` key cannot ship delegable by accident. */
export const auditPermissionKeys = (): PermissionKey[] => PERMISSION_KEYS.filter((key) => key.startsWith("audit:"));

/** Every role-administration key, for the same test. */
export const rolePermissionKeys = (): PermissionKey[] => PERMISSION_KEYS.filter((key) => key.startsWith("role:"));

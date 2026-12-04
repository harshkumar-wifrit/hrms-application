// Segregation of duties (PRD §7 rule 2, spec 26): pairs of permissions that must never meet in one person's
// effective access. Checked when a role's grants are edited and when a role is assigned — always against
// the union of everything the person would then hold (rule 8), so two roles that are each fine alone are
// still refused when together they let one person do both halves.
//
// This is a role-save rule. "Nobody approves their own request" is a different rule — it is per request,
// and belongs to the approval engine (spec 37).
//
// Only the pairs whose permissions exist (or are reserved) today are listed. A module that adds a sensitive
// pair adds it here, next to the permission keys it introduces.
import { AppError } from "../errors.js";
import { isPermission, type Permission } from "./rbac.js";

export type SodConflict = {
  /** Neither order matters: holding both is the conflict. */
  permissions: readonly [Permission, Permission];
  /** Completes "This would let one person both …". */
  action: string;
};

export const SOD_CONFLICTS: readonly SodConflict[] = [
  { permissions: ["payroll:prepare", "payroll:approve"], action: "prepare and approve payroll" },
  { permissions: ["bank_change:create", "bank_change:approve"], action: "create and approve a bank detail change" },
];

/** The first conflict among `permissions`, or null. */
export const findSodConflict = (permissions: ReadonlySet<string>): SodConflict | null =>
  SOD_CONFLICTS.find(({ permissions: [a, b] }) => permissions.has(a) && permissions.has(b)) ?? null;

export const sodMessage = (conflict: SodConflict): string =>
  `This would let one person both ${conflict.action} (${conflict.permissions[0]} + ${conflict.permissions[1]})`;

/** What a set of grants gives, ignoring `none` and keys that no longer exist — the same rule `buildAccess` uses. */
export const grantedPermissions = (grants: Iterable<{ permission: string; scope: string }>): Set<string> => {
  const granted = new Set<string>();
  for (const { permission, scope } of grants) {
    if (scope !== "none" && isPermission(permission)) granted.add(permission);
  }
  return granted;
};

/** Refuses with a 409 naming the pair when `permissions` hold both halves of any rule. */
export const assertNoSodConflict = (permissions: ReadonlySet<string>): void => {
  const conflict = findSodConflict(permissions);
  if (conflict) throw new AppError(409, "CONFLICT", sodMessage(conflict));
};

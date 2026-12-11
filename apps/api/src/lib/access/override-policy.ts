// Which permissions an administrator may set per person, and how (spec 78 §6, decision D-78-1, RBAC-OVR-1).
//
// The one place eligibility is decided. `buildAccess` reads it at request time (so a key tightened here stops a stale
// row at once), the override service reads it on every save, and the GET route sends it to the web — which never keeps
// a copy. Classes:
//   A  Allow and Deny        B  Deny only           C  Allow only
//   D  protected: no individual override at all (security administration, role administration, audit, payroll and
//      bank-change keys — reserved, non-delegable or a segregation-of-duties half)
//   E  managed by another mechanism: protected field groups are lifted per person by `FieldGrant` (spec 27) only
//
// Typed as a `Record` over every key: a new permission fails to compile until someone classifies it, so a new key is
// never individually grantable by default. An Allow is one more grant; it never bypasses own-record rules, contract
// notice protection, official-field protection, statutory/bank controls, document ownership, approval eligibility,
// tenant isolation, segregation of duties, MFA or workflow authorisation — those are checked where they always were.
import type { OverrideAllowScope, OverrideEligibility, PermissionKey } from "@hrms/shared";
import type { Permission, Scope } from "./rbac.js";

export type OverrideClass = "A" | "B" | "C" | "D" | "E";

export type OverridePolicyEntry = {
  class: OverrideClass;
  allow: boolean;
  deny: boolean;
  allowScopes: readonly OverrideAllowScope[];
  /** An active Allow of this key makes the person need a second factor (decision D-78-5). None in P0. */
  requiresMfaOnAllow: boolean;
  /** Why neither Allow nor Deny may be used (classes D and E). */
  lockedReason: string | null;
};

const EVERY_REACH = ["all", "entity", "branch", "department", "team", "self"] as const satisfies readonly OverrideAllowScope[];
const OTHERS_ONLY = ["all", "entity", "branch", "department", "team"] as const satisfies readonly OverrideAllowScope[];
const PLACES_ONLY = ["all", "entity", "branch", "department"] as const satisfies readonly OverrideAllowScope[];
const SELF_ONLY = ["self"] as const satisfies readonly OverrideAllowScope[];

const both = (allowScopes: readonly OverrideAllowScope[]): OverridePolicyEntry => ({
  class: "A",
  allow: true,
  deny: true,
  allowScopes,
  requiresMfaOnAllow: false,
  lockedReason: null,
});
const denyOnly: OverridePolicyEntry = { class: "B", allow: false, deny: true, allowScopes: [], requiresMfaOnAllow: false, lockedReason: null };
const allowOnly = (allowScopes: readonly OverrideAllowScope[]): OverridePolicyEntry => ({
  class: "C",
  allow: true,
  deny: false,
  allowScopes,
  requiresMfaOnAllow: false,
  lockedReason: null,
});
const locked = (lockedReason: string, kind: "D" | "E" = "D"): OverridePolicyEntry => ({
  class: kind,
  allow: false,
  deny: false,
  allowScopes: [],
  requiresMfaOnAllow: false,
  lockedReason,
});

const SECURITY_ADMIN = "Users, sign-in security and company settings are managed through roles only.";
const ROLE_ADMIN = "Role administration cannot be set per person.";
const AUDIT = "Audit log access belongs to named roles and cannot be set per person.";
const PAYROLL = "Payroll and bank-change duties are kept apart by segregation of duties and managed through roles only.";
const FIELD = "Protected fields are opened per person with a field grant, not an individual permission.";
const RESERVED = "Reserved for a feature that is not built yet; managed through roles only.";

export const PERMISSION_OVERRIDE_POLICY: Readonly<Record<PermissionKey, OverridePolicyEntry>> = {
  "employee:read": both(EVERY_REACH),
  "employee:read-personal": both(EVERY_REACH),
  // `self` (owner acceptance case, D-78-1): the record code then opens only the personal & contact, education and
  // emergency-contact sections of one's own record; official fields keep refusing one's own record.
  "employee:write": both(EVERY_REACH),
  "employee:import": denyOnly,
  "employee:export": denyOnly,
  "org:manage": denyOnly,
  "attendance:read": both(EVERY_REACH),
  "attendance:read-location": denyOnly,
  "attendance:read-locked": denyOnly,
  // Spec 54: approval authority comes from the approval chain and delegation, never from a per-person Allow. Protected
  // until the owner decides otherwise (proposed in decisions-made.md, Attendance 52-56 continuation).
  "attendance:approve": locked("Approval authority comes from the approval chain and delegation, not a per-person override."),
  "attendance:regularize": both(SELF_ONLY),
  "attendance:lock": denyOnly,
  "attendance:correct": both(OTHERS_ONLY),
  "attendance:check-in": both(SELF_ONLY),
  "leave:apply": allowOnly(SELF_ONLY),
  "leave:read": both(EVERY_REACH),
  // Changes an entitlement balance: an individual Deny can take it away, but granting it is a role decision (decision LV-ADJ-1).
  "leave:adjust": denyOnly,
  "leave:approve": both(OTHERS_ONLY),
  "leave:policy": denyOnly,
  "device:map-users": denyOnly,
  "report:view": both(OTHERS_ONLY),
  "report:export": denyOnly,
  "settings:manage": locked(SECURITY_ADMIN),
  "role:manage": locked(ROLE_ADMIN),
  "role:assign": locked(ROLE_ADMIN),
  "audit:read": locked(AUDIT),
  "audit:export": locked(AUDIT),
  "document:view": both(EVERY_REACH),
  "document:upload": both(EVERY_REACH),
  "document:manage": both(PLACES_ONLY),
  "approval:act": both(OTHERS_ONLY),
  "approval:configure": denyOnly,
  "resignation:submit": allowOnly(SELF_ONLY),
  "resignation:manage": both(PLACES_ONLY),
  "policy:configure": denyOnly,
  "onboarding:configure": denyOnly,
  "onboarding:manage": both(PLACES_ONLY),
  "holiday:manage": denyOnly,
  // Spec 49: shift configuration is a role matter; assigning a shift to someone is allowed per person, for others only.
  "shift:manage": denyOnly,
  "roster:assign": both(OTHERS_ONLY),
  "field:salary:read": locked(FIELD, "E"),
  "field:salary:write": locked(FIELD, "E"),
  "field:bank:read": locked(FIELD, "E"),
  "field:bank:write": locked(FIELD, "E"),
  "field:statutory_id:read": locked(FIELD, "E"),
  "field:statutory_id:write": locked(FIELD, "E"),
  "field:medical:read": locked(FIELD, "E"),
  "field:medical:write": locked(FIELD, "E"),
  "field:disciplinary:read": locked(FIELD, "E"),
  "field:disciplinary:write": locked(RESERVED),
  "payroll:prepare": locked(PAYROLL),
  "payroll:approve": locked(PAYROLL),
  "bank_change:create": locked(PAYROLL),
  "bank_change:approve": locked(PAYROLL),
};

const policyOf = (permission: string): OverridePolicyEntry | null =>
  Object.prototype.hasOwnProperty.call(PERMISSION_OVERRIDE_POLICY, permission) ? PERMISSION_OVERRIDE_POLICY[permission as PermissionKey] : null;

/** Whether an Allow of `permission` at `scope` may exist. Unknown keys and scopes the policy does not list: never. */
export const isAllowEligible = (permission: string, scope: Scope | string | null): boolean => {
  const entry = policyOf(permission);
  return Boolean(entry?.allow && scope && (entry.allowScopes as readonly string[]).includes(scope));
};

/** Whether a Deny of `permission` may exist (and so take effect). Unknown keys: never. */
export const isDenyEligible = (permission: string): boolean => Boolean(policyOf(permission)?.deny);

/** What the drawer may offer for a key. Unknown keys are fully locked. */
export const overrideEligibility = (permission: string): OverrideEligibility => {
  const entry = policyOf(permission);
  if (!entry) return { allow: false, deny: false, allowScopes: [], lockedReason: "This permission cannot be set per person." };
  return { allow: entry.allow, deny: entry.deny, allowScopes: [...entry.allowScopes], lockedReason: entry.lockedReason };
};

/** Keys whose active Allow makes the holder need a second factor (D-78-5). Empty in P0. */
export const MFA_ON_ALLOW_PERMISSIONS: readonly Permission[] = (Object.entries(PERMISSION_OVERRIDE_POLICY) as [Permission, OverridePolicyEntry][])
  .filter(([, entry]) => entry.allow && entry.requiresMfaOnAllow)
  .map(([permission]) => permission);

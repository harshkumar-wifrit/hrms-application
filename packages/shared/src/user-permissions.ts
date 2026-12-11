import { z } from "zod";
import { reasonSchema } from "./common.ts";
import { PERMISSION_KEYS, type PermissionKey, type PermissionScope, type TenantRole } from "./roles.ts";
import type { SettingsUser } from "./settings.ts";

// Individual user permission overrides (spec 78, RBAC-OVR-1). Per user and per permission an administrator chooses
// Inherit (no override: the roles decide), Allow (one more grant, at a scope) or Deny (the permission is removed
// whatever the roles give). Which keys accept which mode is decided by the API's central policy
// (`apps/api/src/lib/access/override-policy.ts`) and sent to the web in every GET; the web never keeps its own copy.

/** The scopes an individual Allow may use. `masked` and `none` are never Allow scopes. */
export const OVERRIDE_ALLOW_SCOPES = ["all", "entity", "branch", "department", "team", "self"] as const;
export type OverrideAllowScope = (typeof OVERRIDE_ALLOW_SCOPES)[number];

export const OVERRIDE_MODES = ["inherit", "allow", "deny"] as const;
export type OverrideMode = (typeof OVERRIDE_MODES)[number];

export type OverrideEffect = "allow" | "deny";

/** Why an override ended. `changed`: replaced by a new save; the others name who or what ended it. */
export type OverrideEndReason = "changed" | "reset" | "revoked" | "access_review" | "revalidation";

/** The scopes whose reach is one chosen target (a legal entity, a branch or a department). */
export const OVERRIDE_TARGETED_SCOPES = ["entity", "branch", "department"] as const satisfies readonly OverrideAllowScope[];

export const isOverrideTargetedScope = (scope: string): scope is (typeof OVERRIDE_TARGETED_SCOPES)[number] =>
  (OVERRIDE_TARGETED_SCOPES as readonly string[]).includes(scope);

// ─── Categories and descriptions ─────────────────────────────────────────────────────────────────

/** Groups for the User permissions drawer, derived from the key's prefix (the code has no other category concept). */
export const PERMISSION_CATEGORIES = [
  "employees",
  "organisation",
  "attendance",
  "leave",
  "devices",
  "reports",
  "settings",
  "roles",
  "audit",
  "documents",
  "approvals",
  "resignation",
  "policies",
  "onboarding",
  "holidays",
  "protected_fields",
  "payroll",
] as const;
export type PermissionCategory = (typeof PERMISSION_CATEGORIES)[number];

export const PERMISSION_CATEGORY_LABELS: Record<PermissionCategory, string> = {
  employees: "Employees",
  organisation: "Organisation",
  attendance: "Attendance",
  leave: "Leave",
  devices: "Devices",
  reports: "Reports",
  settings: "Settings",
  roles: "Roles",
  audit: "Audit",
  documents: "Documents",
  approvals: "Approvals",
  resignation: "Resignation",
  policies: "Policies",
  onboarding: "Onboarding",
  holidays: "Holidays",
  protected_fields: "Protected fields",
  payroll: "Payroll and bank changes",
};

const PREFIX_CATEGORY: Record<string, PermissionCategory> = {
  employee: "employees",
  org: "organisation",
  attendance: "attendance",
  leave: "leave",
  device: "devices",
  report: "reports",
  settings: "settings",
  role: "roles",
  audit: "audit",
  document: "documents",
  approval: "approvals",
  resignation: "resignation",
  policy: "policies",
  onboarding: "onboarding",
  holiday: "holidays",
  field: "protected_fields",
  payroll: "payroll",
  bank_change: "payroll",
};

export const permissionCategory = (permission: string): PermissionCategory => PREFIX_CATEGORY[permission.split(":")[0] ?? ""] ?? "settings";

/** One plain sentence per key. A `Record` over every key, so a new key fails to compile until it is described. */
export const PERMISSION_DESCRIPTIONS: Record<PermissionKey, string> = {
  "employee:read": "View employee profiles and the directory",
  "employee:read-personal": "View personal sections: date of birth, addresses, education, emergency contacts",
  "employee:write": "Edit employee records. On one's own record: personal & contact details, education and emergency contacts only",
  "employee:import": "Import employees in bulk from a file",
  "employee:export": "Export employee data to a file",
  "org:manage": "Manage legal entities, branches, departments, designations and cost centres",
  "attendance:read": "View attendance",
  "attendance:read-location": "View retained punch coordinates",
  "attendance:read-locked": "View finalized attendance",
  "attendance:approve": "Review attendance requests and punches",
  "attendance:regularize": "Request attendance regularization",
  "attendance:lock": "Finalize attendance periods",
  "attendance:correct": "Correct attendance days (with a reason)",
  "attendance:check-in": "Check in and out",
  "leave:apply": "Apply for leave",
  "leave:read": "View leave balances and ledger",
  "leave:adjust": "Adjust leave balances",
  "leave:approve": "Approve leave",
  "leave:policy": "Configure leave policies",
  "device:map-users": "Map biometric device users to employees",
  "report:view": "View reports",
  "report:export": "Export reports",
  "settings:manage": "Manage users, sign-in security and company settings",
  "role:manage": "Edit roles and what they grant",
  "role:assign": "Give and take away roles",
  "audit:read": "Read the audit log",
  "audit:export": "Export the audit log",
  "document:view": "View employee documents",
  "document:upload": "Upload employee documents",
  "document:manage": "Verify, replace and remove employee documents",
  "approval:act": "Approve requests in the approvals inbox",
  "approval:configure": "Configure approval chains and reassign approvals",
  "resignation:submit": "Submit one's own resignation",
  "resignation:manage": "Manage resignations and contractual notice periods",
  "policy:configure": "Publish versions of company policies",
  "onboarding:configure": "Configure onboarding templates and the joining-form window",
  "onboarding:manage": "Verify joining forms and confirm or cancel joinings",
  "holiday:manage": "Manage holiday calendars and optional-holiday picks",
  "shift:manage": "Manage shifts, shift versions, rotation patterns and default shifts",
  "roster:assign": "Assign shifts and one-day roster changes",
  "field:salary:read": "Read salary details",
  "field:salary:write": "Change salary details",
  "field:bank:read": "Read bank details",
  "field:bank:write": "Change bank details",
  "field:statutory_id:read": "Read statutory identifiers",
  "field:statutory_id:write": "Change statutory identifiers",
  "field:medical:read": "Read medical details and dependents",
  "field:medical:write": "Change medical details and dependents",
  "field:disciplinary:read": "Read disciplinary notes",
  "field:disciplinary:write": "Write disciplinary notes",
  "payroll:prepare": "Prepare payroll",
  "payroll:approve": "Approve payroll",
  "bank_change:create": "Create a bank detail change",
  "bank_change:approve": "Approve a bank detail change",
};

// ─── Responses ───────────────────────────────────────────────────────────────────────────────────

export type PermissionTargetKind = "entity" | "branch" | "department";

/** The one entity, branch or department a targeted Allow reaches. `name` is null if the target no longer resolves. */
export type PermissionTarget = { kind: PermissionTargetKind; id: string; name: string | null };

/** What the person's roles give one permission, and which roles give it. */
export type InheritedPermission = {
  scope: PermissionScope;
  sources: { roleName: string; scope: PermissionScope; target: string | null }[];
};

export type UserPermissionOverrideItem = {
  id: string;
  effect: OverrideEffect;
  scope: OverrideAllowScope | null;
  target: PermissionTarget | null;
  reason: string;
  createdBy: string;
  createdAt: string;
};

export type OverrideEligibility = {
  allow: boolean;
  deny: boolean;
  allowScopes: OverrideAllowScope[];
  /** Set when neither Allow nor Deny may be used: why the permission is locked. */
  lockedReason: string | null;
};

export type UserPermissionRow = {
  permission: PermissionKey;
  category: PermissionCategory;
  description: string;
  inherited: InheritedPermission;
  override: UserPermissionOverrideItem | null;
  /** The result every route sees: roles, plus an eligible Allow, minus a Deny. */
  effective: { scope: PermissionScope };
  eligibility: OverrideEligibility;
  /** An override that changes nothing today (an Allow the roles already cover, a Deny of something not held). */
  noEffect: boolean;
};

export type UserPermissionsResponse = {
  user: {
    id: string;
    name: string;
    email: string;
    status: string;
    role: string;
    employee: { id: string; code: string; name: string } | null;
  };
  roles: { id: string; roleName: string; scope: string | null }[];
  permissions: UserPermissionRow[];
  /** The active places an Allow may be limited to. */
  targets: {
    entities: { id: string; name: string }[];
    branches: { id: string; name: string; legalEntityId: string }[];
    departments: { id: string; name: string }[];
  };
  /** Of the person's active overrides: send it back with a change, so a stale drawer cannot overwrite someone else's change. */
  fingerprint: string;
  editable: boolean;
  notEditableReason: string | null;
};

export type SaveUserPermissionsResponse = UserPermissionsResponse & { notified: boolean };

export type UserPermissionHistoryItem = {
  id: string;
  permission: string;
  effect: OverrideEffect;
  scope: OverrideAllowScope | null;
  target: PermissionTarget | null;
  reason: string;
  createdBy: string;
  createdAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  endReason: OverrideEndReason | null;
};

export type UserPermissionHistoryResponse = { items: UserPermissionHistoryItem[] };

/** An active individual override on the access review (PRD §7 rule 7): every active Allow and Deny (RBAC-OVR-1). */
export type AccessReviewOverrideItem = {
  /** The override id — what confirm and revoke act on. */
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  permission: string;
  effect: OverrideEffect;
  scope: OverrideAllowScope | null;
  /** e.g. "Branch · Pune"; null when not limited to a place. */
  target: string | null;
  reason: string;
  createdBy: string;
  createdAt: string;
  lastConfirmedAt: string | null;
  lastConfirmedBy: string | null;
};

// ─── Requests ────────────────────────────────────────────────────────────────────────────────────

const FINGERPRINT_MAX_LENGTH = 100;

const fingerprintSchema = z
  .string({ message: "Reload the permissions and try again" })
  .trim()
  .min(1, "Reload the permissions and try again")
  .max(FINGERPRINT_MAX_LENGTH, "Reload the permissions and try again");

const permissionChangeSchema = z
  .object({
    permission: z.string().trim().min(1, "Choose a permission").max(100),
    mode: z.enum(OVERRIDE_MODES, { message: "Choose Inherit, Allow or Deny" }),
    scope: z
      .enum(OVERRIDE_ALLOW_SCOPES, { message: "Choose a scope" })
      .nullish()
      .transform((value) => value ?? null),
    targetId: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .nullish()
      .transform((value) => value ?? null),
  })
  .superRefine((change, ctx) => {
    if (change.mode === "allow") {
      if (!change.scope) ctx.addIssue({ code: "custom", message: `Choose a scope for ${change.permission}`, path: ["scope"] });
      else if (isOverrideTargetedScope(change.scope) && !change.targetId) {
        ctx.addIssue({ code: "custom", message: `Choose which ${change.scope === "entity" ? "legal entity" : change.scope} ${change.permission} is limited to`, path: ["targetId"] });
      } else if (!isOverrideTargetedScope(change.scope) && change.targetId) {
        ctx.addIssue({ code: "custom", message: `${change.permission} at this scope is not limited to a place`, path: ["targetId"] });
      }
    } else if (change.scope || change.targetId) {
      ctx.addIssue({ code: "custom", message: `Only an Allow takes a scope (${change.permission})`, path: ["scope"] });
    }
  });

export const saveUserPermissionsSchema = z
  .object({
    reason: reasonSchema,
    fingerprint: fingerprintSchema,
    changes: z.array(permissionChangeSchema).min(1, "Change at least one permission").max(PERMISSION_KEYS.length),
  })
  .refine((value) => new Set(value.changes.map((change) => change.permission)).size === value.changes.length, {
    message: "A permission can only be listed once",
    path: ["changes"],
  });

export type SaveUserPermissionsInput = z.infer<typeof saveUserPermissionsSchema>;
export type UserPermissionChange = SaveUserPermissionsInput["changes"][number];

export const resetUserPermissionsSchema = z.object({ reason: reasonSchema, fingerprint: fingerprintSchema });
export type ResetUserPermissionsInput = z.infer<typeof resetUserPermissionsSchema>;

/** Confirming or revoking an individual override on the access review: a reason is required for both. */
export const overrideReviewSchema = z.object({ reason: reasonSchema });
export type OverrideReviewInput = z.infer<typeof overrideReviewSchema>;

/**
 * An individual override a role change revoked because it no longer applied (spec 78 §10). Role-change responses carry
 * the list as `revokedOverrides`, so the administrator is told (§17); it is usually empty.
 */
export type RevokedOverride = { userId: string; permission: string; rule: string };

/** `PATCH /api/settings/users/:id/role`. */
export type ChangeUserRoleResponse = { item: SettingsUser; revokedOverrides: RevokedOverride[] };
/** `PATCH /api/settings/roles/:roleId/grants`. */
export type RoleGrantsResponse = { item: TenantRole; revokedOverrides: RevokedOverride[] };
/** `POST /api/settings/users/:id/roles/:userRoleId/revoke` and `POST /api/settings/access-review/:userRoleId/revoke`. */
export type RevokeRoleResponse = { ok: true; revokedOverrides: RevokedOverride[] };

import { z } from "zod";
import { REASON_MAX_LENGTH, reasonSchema } from "./common.ts";
import type { AccessReviewOverrideItem, RevokedOverride } from "./user-permissions.ts";

/**
 * How far a grant reaches. `entity`, `branch` and `department` are narrowed to a target chosen when the
 * role is assigned; `team` is the live reporting chain; `self` is the user's own record. `masked` (spec 27)
 * is not a record-breadth scope like the others — it says the holder may see that a protected field exists
 * but only a masked form of its value (PRD "V masked unless granted"), for whichever records the route's
 * own permission already let them reach.
 */
export const PERMISSION_SCOPES = ["all", "entity", "branch", "department", "team", "self", "masked", "none"] as const;
export type PermissionScope = (typeof PERMISSION_SCOPES)[number];

/**
 * The field groups that need their own permission, encryption at rest, and absence (not hiding) from any
 * response without it (spec 27, PRD §7 rule 1 / §11). Aadhaar is deliberately not one of these — the PRD
 * says it is not collected.
 */
export const FIELD_GROUPS = ["salary", "bank", "statutory_id", "medical", "disciplinary"] as const;
export type FieldGroup = (typeof FIELD_GROUPS)[number];

/**
 * Every permission key the product defines (spec 25/26). The single source of truth, so the API and the
 * web can never drift apart on what a permission is called: `apps/api/src/lib/access/rbac.ts` imports this list
 * instead of declaring its own (spec 26a).
 */
export const PERMISSION_KEYS = [
  "employee:read",
  // The personal sections of a record — date of birth, addresses, education, emergency contacts (spec 34). Roles the
  // PRD gives a "limited" profile (Manager, Team Lead, Department Head, Payroll Admin) see directory fields without it.
  "employee:read-personal",
  "employee:write",
  "employee:import",
  "employee:export",
  "org:manage",
  "attendance:read",
  "attendance:read-location",
  "attendance:read-locked",
  "attendance:approve",
  "attendance:regularize",
  "attendance:lock",
  "attendance:correct",
  "attendance:check-in",
  "leave:apply",
  "leave:read",
  "leave:adjust",
  "leave:approve",
  "leave:policy",
  "device:map-users",
  "report:view",
  "report:export",
  "settings:manage",
  "role:manage",
  "role:assign",
  "audit:read",
  "audit:export",
  "document:view",
  "document:upload",
  "document:manage",
  "approval:act",
  "approval:configure",
  "resignation:submit",
  "resignation:manage",
  // Versioned, effective-dated policy configuration (spec 33): who may publish a new version of a policy.
  "policy:configure",
  // Onboarding (spec 46, ONB-001/002, AU-07): who edits onboarding templates and the joining-form window, and who
  // verifies joining forms and confirms or cancels joinings. Neither implies a field permission: verifying bank,
  // statutory or medical items also needs that group's write permission.
  "onboarding:configure",
  "onboarding:manage",
  // Holiday calendars per location (spec 48, LVE-007; PRD §7 "G (HR policies)"): calendars, holidays, branch and company
  // default assignments, publishing, and resolving employees' optional-holiday picks. Seeing one's own calendar and
  // picking one's own optional holidays needs no extra permission.
  "holiday:manage",
  // Shift master and rotation patterns (spec 49, ATT-003): shift definitions, their versions, defaults and rotations.
  // Seeing the roster and the shift list needs only `attendance:read`.
  "shift:manage",
  // Shift assignments, bulk assignment and one-day roster overrides (spec 49, ATT-003), within the caller's scope.
  "roster:assign",
  // Field-level protection (spec 27): salary, bank, statutory_id, medical, disciplinary. A general profile
  // permission (employee:read, etc.) never implies these.
  "field:salary:read",
  "field:salary:write",
  "field:bank:read",
  "field:bank:write",
  "field:statutory_id:read",
  "field:statutory_id:write",
  "field:medical:read",
  "field:medical:write",
  "field:disciplinary:read",
  "field:disciplinary:write",
  // Reserved for the payroll and bank-detail features (spec 26): no route enforces them yet.
  "payroll:prepare",
  "payroll:approve",
  "bank_change:create",
  "bank_change:approve",
] as const;
export type PermissionKey = (typeof PERMISSION_KEYS)[number];

export type RoleStatus = "active" | "inactive";

/** One of the tenant's roles — the 13 PRD templates copied into it, plus any it has cloned (spec 26). */
export type TenantRole = {
  id: string;
  code: string;
  name: string;
  isSystem: boolean;
  status: RoleStatus;
  /** The template a custom role was cloned from; null on a template. */
  basedOn: string | null;
  /** Holders must sign in with a second factor (spec 32). True for every role that `mfaMandatory` covers. */
  requiresMfa: boolean;
  /** PLT-002 makes this role require a second factor (it is Super Admin, Payroll Admin or a copy of one), so it cannot be switched off. */
  mfaMandatory: boolean;
  /** Distinct users holding the role. */
  userCount: number;
};

/** The tenant's permission matrix straight from its role grants — one row per permission, one column per role. */
export type RolesMatrixResponse = {
  roles: TenantRole[];
  /** `scopes` is keyed by `TenantRole.code`. */
  rows: { permission: string; scopes: Record<string, PermissionScope> }[];
};

/** A user holding a role, with the one target it is narrowed to (if any). */
export type UserRoleItem = {
  id: string;
  userId: string;
  roleId: string;
  roleCode: string;
  roleName: string;
  scopeEntityId: string | null;
  scopeBranchId: string | null;
  scopeDepartmentId: string | null;
  grantedBy: string;
  grantedAt: string;
};

/** `revokedOverrides`: individual overrides the assignment revoked as no longer valid (spec 78 §10); usually empty. */
export type UserRoleResponse = { item: UserRoleItem; revokedOverrides: RevokedOverride[] };

const optionalScopeTarget = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .nullish()
  .transform((value) => value ?? null);

export const assignRoleSchema = z.object({
  roleId: z.string().trim().min(1, "Choose a role").max(100),
  scopeEntityId: optionalScopeTarget,
  scopeBranchId: optionalScopeTarget,
  scopeDepartmentId: optionalScopeTarget,
  reason: reasonSchema,
});

export type AssignRoleInput = z.infer<typeof assignRoleSchema>;

export const revokeRoleSchema = z.object({ reason: reasonSchema });
export type RevokeRoleInput = z.infer<typeof revokeRoleSchema>;

export const updateRoleGrantsSchema = z
  .object({
    grants: z
      .array(
        z.object({
          permission: z.string().trim().min(1, "Choose a permission").max(100),
          scope: z.enum(PERMISSION_SCOPES, { message: "Choose a scope" }),
        }),
      )
      .min(1, "Change at least one permission")
      .max(200),
    reason: reasonSchema,
  })
  .refine((value) => new Set(value.grants.map((grant) => grant.permission)).size === value.grants.length, {
    message: "A permission can only be listed once",
    path: ["grants"],
  });

export type UpdateRoleGrantsInput = z.infer<typeof updateRoleGrantsSchema>;

export const ROLE_NAME_MAX_LENGTH = 100;

/** Clone a role into an editable copy; the copy starts with the same grants. */
export const cloneRoleSchema = z.object({
  name: z
    .string({ message: "Enter a name for the new role" })
    .trim()
    .min(2, "Enter a name for the new role")
    .max(ROLE_NAME_MAX_LENGTH, `Name must be ${ROLE_NAME_MAX_LENGTH} characters or fewer`),
  reason: reasonSchema,
});

export type CloneRoleInput = z.infer<typeof cloneRoleSchema>;

/** Require (or stop requiring) a second factor of everyone who holds a role. */
export const setRoleMfaSchema = z.object({ requiresMfa: z.boolean({ message: "Choose whether this role requires two-factor authentication" }), reason: reasonSchema });
export type SetRoleMfaInput = z.infer<typeof setRoleMfaSchema>;

/** Deactivating or reactivating a role. */
export const roleStatusChangeSchema = z.object({ reason: reasonSchema });
export type RoleStatusChangeInput = z.infer<typeof roleStatusChangeSchema>;

export type RoleItemResponse = { item: TenantRole };

/** What the Manage roles dialog offers: the roles that can be assigned and the places a role can be limited to. */
export type RoleAssignmentOptions = {
  roles: { id: string; code: string; name: string; isSystem: boolean; needsTarget: boolean }[];
  entities: { id: string; name: string }[];
  branches: { id: string; name: string; legalEntityId: string }[];
  departments: { id: string; name: string }[];
};

/** Confirming a row on the access review. The note is optional: confirming is "this is still right". */
export const confirmAccessSchema = z.object({
  note: z
    .string()
    .trim()
    .max(REASON_MAX_LENGTH, `Note must be ${REASON_MAX_LENGTH} characters or fewer`)
    .nullish()
    .transform((value) => (value ? value : null)),
});

export type ConfirmAccessInput = z.infer<typeof confirmAccessSchema>;

/** One role assignment that carries a sensitive permission (PRD §7 rule 7). */
export type AccessReviewItem = {
  /** The UserRole id — what Confirm and Revoke act on. */
  id: string;
  userId: string;
  userName: string;
  userEmail: string;
  roleId: string;
  roleName: string;
  /** e.g. "Department · Production"; null when the role is company-wide. */
  scope: string | null;
  /** The sensitive permissions the assignment gives, e.g. `audit:export`. */
  sensitivePermissions: string[];
  grantedBy: string;
  grantedAt: string;
  /** The latest confirmation, if any. */
  lastConfirmedAt: string | null;
  lastConfirmedBy: string | null;
};

export type AccessReviewResponse = {
  items: AccessReviewItem[];
  /** Active individual permission overrides to review (spec 78): every active Allow and Deny (RBAC-OVR-1). */
  overrides: AccessReviewOverrideItem[];
};

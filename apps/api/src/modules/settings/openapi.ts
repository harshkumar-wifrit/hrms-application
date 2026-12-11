import { z } from "zod";
import {
  assignRoleSchema,
  changeUserRoleSchema,
  cloneRoleSchema,
  confirmAccessSchema,
  inviteUserSchema,
  mfaResetSchema,
  OVERRIDE_ALLOW_SCOPES,
  overrideReviewSchema,
  PERMISSION_CATEGORIES,
  policyDraftEditSchema,
  policyDraftSchema,
  policyCancelSchema,
  policyReplaceSchema,
  policyDeactivateSchema,
  policyPreviewSchema,
  policyEndImpactQuerySchema,
  resetUserPermissionsSchema,
  revokeRoleSchema,
  saveUserPermissionsSchema,
  roleStatusChangeSchema,
  securityPolicySchema,
  setRoleMfaSchema,
  settingsAuditQuerySchema,
  updateCompanySchema,
  updateRoleGrantsSchema,
  employeeGroupAssignmentSchema,
  employeeGroupCreateSchema,
  employeeGroupEmployeeQuerySchema,
  employeeGroupMemberEndSchema,
  employeeGroupStatusSchema,
  employeeGroupUpdateSchema,
  POLICY_VERSION_STATUSES,
} from "@hrms/shared";
import type { RouteGuard } from "../../lib/route-guard.js";
import { EMPLOYEE_ID_FORMAT_DEFAULTS } from "../../lib/policy/types/employee-id-format.js";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemOf, itemsOf, okBody, pageOf, row } from "../../openapi/common.js";
import { leaveTypeInput, leaveTypeEdit, leaveTypeQuery } from "./leave-types-service.js";

// The policy example is the only registered policy type's defaults: it is valid for that type by construction.
const policyConfigExample = { config: EMPLOYEE_ID_FORMAT_DEFAULTS };
const leaveDraftExample = {
  scopeType: "none", scopeId: null, effectiveFrom: "2027-01-01", changeReason: "Introduce the reviewed leave policy",
  config: { schemaVersion: 1, policyName: "Annual leave rules", rules: [{
    leaveTypeId: "your-leave-type-id",
    eligibility: { genders: null, minimumTenureDays: 0, probation: "allowed", probationCap: null },
    application: { halfDayAllowed: true, minimumNoticeDays: 2, maximumBackdateDays: 0, maximumConsecutive: "10", documentThreshold: null, documentTypeId: null },
    balance: { overdraftAllowed: false, maximumOverdraft: "0", insufficientBalance: "block" },
    accrual: { frequency: "monthly", annualGrant: null, monthlyAmount: "1.75", monthlyDay: 1, proRata: "days", joiningDayCutoff: null, rounding: "none", probation: "accrue_unusable" },
    leaveYearStartMonth: null,
    carryForward: { cap: "5", expiryMonths: 12, excess: "lapse", maximumEncashable: null },
  }] },
};

// Settings belongs to no module, so a tenant whose subscriptions have all lapsed can still reach it.
const settingsGuard: RouteGuard = { kind: "tenant", permission: "settings:manage" };
const roleManageGuard: RouteGuard = { kind: "tenant", permission: "role:manage" };
const roleAssignGuard: RouteGuard = { kind: "tenant", permission: "role:assign" };

const reasonNote = "A reason is required and is kept on the audit row.";
const scope = z.enum(["all", "entity", "branch", "department", "team", "self", "masked", "none"]);

// ─── Company and subscription ────────────────────────────────────────────────────────────────────

const company = row({
  name: z.string(),
  slug: z.string(),
  timezone: z.string().describe("IANA zone. Times are stored in UTC and shown in this zone."),
  address: z.string().nullable(),
  contactEmail: z.string().nullable(),
  contactPhone: z.string().nullable(),
  legalEntityCount: z.number().int().describe("Active legal entities; they are managed under Core HR → Organization."),
});

describeRoute({
  method: "get",
  path: "/api/settings/company",
  operationId: "company.get",
  summary: "The company profile",
  tag: "settings",
  guard: settingsGuard,
  responses: { 200: { description: "The profile.", schema: z.object({ company }) } },
});

describeRoute({
  method: "patch",
  path: "/api/settings/company",
  operationId: "company.update",
  summary: "Edit the company profile",
  description: "An unchanged save writes no audit row.",
  tag: "settings",
  guard: settingsGuard,
  request: { body: updateCompanySchema, fieldExamples: { name: "Acme Technologies" } },
  responses: { 200: { description: "Saved.", schema: z.object({ company }) } },
});

describeRoute({
  method: "get",
  path: "/api/settings/subscription",
  operationId: "subscription.get",
  summary: "The tenant's own module subscriptions",
  description: "Read-only, and deliberately without plan or price: billing is off-platform.",
  tag: "settings",
  guard: settingsGuard,
  responses: {
    200: {
      description: "One row per module.",
      schema: z.object({
        modules: z.array(
          row({
            moduleCode: z.string(),
            moduleName: z.string(),
            effectiveStatus: z.string(),
            graceDaysLeft: z.number().int(),
            endsAt: isoTimestamp,
            seatLimit: z.number().int().nullable(),
            seatsUsed: z.number().int(),
          }),
        ),
      }),
    },
  },
});

// ─── Users ───────────────────────────────────────────────────────────────────────────────────────

const roleChip = row({
  id: z.string().describe("The assignment (`UserRole`) id — what a revoke acts on."),
  roleId: z.string(),
  roleCode: z.string(),
  roleName: z.string(),
  scope: z.string().nullable().describe("e.g. `Department · Production`; null when company-wide."),
});

/**
 * Spec 78 §10: a role change revalidates the affected users' individual overrides in its own transaction; the ones it
 * revoked as no longer valid come back here, so the administrator is told. Usually empty.
 */
const revokedOverrides = z
  .array(
    z.object({
      userId: z.string(),
      permission: z.string(),
      rule: z.string().describe("Why it no longer applies, e.g. \"its branch is no longer active\"."),
    }),
  )
  .describe("Individual permission overrides this change revoked as no longer valid (spec 78 §10). Usually empty.");

const settingsUser = row({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string().describe("The primary role: landing page and label. It grants nothing; `roles` is what the user holds."),
  status: z.enum(["invited", "active", "disabled"]),
  employee: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  lastSignIn: isoTimestamp.nullable(),
  roles: z.array(roleChip),
  mfaEnrolled: z.boolean().optional().describe("Has a second factor on. Only the users list fills it."),
  canAdminister: z
    .boolean()
    .optional()
    .describe("May the viewer change this person's roles, permissions, sessions and sign-in (PLT-004). Only the users list fills it; false for a protected administrator beyond the viewer's authority."),
});

const roleItem = row({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  isSystem: z.boolean().describe("A template copied into the tenant, as opposed to a clone."),
  status: z.enum(["active", "inactive"]),
  basedOn: z.string().nullable(),
  requiresMfa: z.boolean().describe("Holders must sign in with a second factor."),
  mfaMandatory: z.boolean().describe("PLT-002 requires it for this role (Super Admin, Payroll Admin, or a copy of one), so it cannot be switched off."),
  userCount: z.number().int(),
});

describeRoute({
  method: "get",
  path: "/api/settings/users",
  operationId: "users.list",
  summary: "The tenant's logins",
  description: "Open to anyone who can manage settings or assign roles, so the people a role is assigned to can be listed.",
  tag: "users",
  guard: { kind: "tenant", permission: ["settings:manage", "role:assign"] },
  responses: { 200: { description: "Users.", schema: itemsOf(settingsUser) } },
});

describeRoute({
  method: "get",
  path: "/api/settings/users/employee-options",
  operationId: "users.employeeOptions",
  summary: "Employees who can still be linked to a new login",
  description: "Active employees without a login, matched by name or code.",
  tag: "users",
  guard: settingsGuard,
  request: { query: z.object({ q: z.string().max(100).optional() }) },
  responses: { 200: { description: "Matches.", schema: itemsOf(row({ id: z.string(), code: z.string(), name: z.string() })) } },
});

describeRoute({
  method: "post",
  path: "/api/settings/users",
  operationId: "users.invite",
  summary: "Invite a user",
  description: "Creates an `invited` login with an unusable placeholder password and emails the person a single-use link (valid 7 days) to choose their own. The email must be new across every company (400 on `email`). The invite gives the login a role, so it also needs `role:assign`, and `role:manage` for a role that manages roles (Tenant Admin) — 403 otherwise (fix 09).",
  tag: "users",
  guard: settingsGuard,
  request: { body: inviteUserSchema },
  responses: { 201: { description: "Created.", schema: itemOf(settingsUser) } },
});

describeRoute({
  method: "patch",
  path: "/api/settings/users/:id/role",
  operationId: "users.changeRole",
  summary: "Change a user's primary role",
  description:
    `Swaps the matching template role. ${reasonNote} You cannot change your own role (409), nor leave the tenant without an active Super Admin (409). ` +
    "Like assigning and revoking, it also needs `role:assign`, and `role:manage` when the old or the new role manages roles (Tenant Admin) — 403 otherwise, read from live grants (fix 09).",
  tag: "users",
  guard: settingsGuard,
  request: { params: { id: "The user's id" }, body: changeUserRoleSchema },
  responses: { 200: { description: "Saved.", schema: z.object({ item: settingsUser, revokedOverrides }) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/settings/users/:id/mfa/reset",
  operationId: "users.resetMfa",
  summary: "Reset a locked-out person's two-factor authentication",
  description:
    `Removes their factor and recovery codes, ends every session of the account and notifies them. ${reasonNote} ` +
    "You cannot reset your own (409), nor someone who has none (409). Another tenant's user is a 404.",
  tag: "users",
  guard: { kind: "tenant", permission: ["settings:manage", "role:manage"] },
  request: { params: { id: "The user's id" }, body: mfaResetSchema },
  responses: { 200: { description: "Reset.", schema: okBody } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/settings/users/:id/disable",
  operationId: "users.disable",
  summary: "Disable a user",
  description:
    "Revokes every refresh token in the same transaction, and the user's live session ends on its next request. You cannot disable yourself (409), nor the tenant's last active Super Admin (409). " +
    "Someone who holds a role that assigns roles can only be disabled with `role:assign` as well, and someone who holds one that manages roles with `role:manage` — 403 otherwise (fix 09).",
  tag: "users",
  guard: settingsGuard,
  request: { params: { id: "The user's id" } },
  responses: { 200: { description: "Disabled.", schema: itemOf(settingsUser) } },
  errors: [409],
});

// ─── Roles ───────────────────────────────────────────────────────────────────────────────────────

describeRoute({
  method: "get",
  path: "/api/settings/roles",
  operationId: "roles.list",
  summary: "The permission matrix",
  description: "The tenant's roles and, for each permission, the scope every role grants it — read from the tenant's own grants.",
  tag: "roles",
  guard: roleManageGuard,
  responses: {
    200: {
      description: "Roles and one row per permission.",
      schema: z.object({
        roles: z.array(roleItem),
        rows: z.array(z.object({ permission: z.string(), scopes: z.record(z.string(), scope).describe("Keyed by role `code`.") })),
      }),
    },
  },
});

describeRoute({
  method: "get",
  path: "/api/settings/roles/assignment-options",
  operationId: "roles.assignmentOptions",
  summary: "What the Manage roles dialog offers",
  description: "The roles that can be assigned and the places a role can be limited to.",
  tag: "roles",
  guard: roleAssignGuard,
  responses: {
    200: {
      description: "Options.",
      schema: z.object({
        roles: z.array(row({ id: z.string(), code: z.string(), name: z.string(), isSystem: z.boolean(), needsTarget: z.boolean() })),
        entities: z.array(row({ id: z.string(), name: z.string() })),
        branches: z.array(row({ id: z.string(), name: z.string(), legalEntityId: z.string() })),
        departments: z.array(row({ id: z.string(), name: z.string() })),
      }),
    },
  },
});

describeRoute({
  method: "post",
  path: "/api/settings/roles/:roleId/clone",
  operationId: "roles.clone",
  summary: "Clone a role",
  description: `The copy starts with the same grants and is editable. ${reasonNote}`,
  tag: "roles",
  guard: roleManageGuard,
  request: { params: { roleId: "The role to copy" }, body: cloneRoleSchema, fieldExamples: { name: "Finance Approver" } },
  responses: { 201: { description: "Created.", schema: itemOf(roleItem) } },
});

describeRoute({
  method: "patch",
  path: "/api/settings/roles/:roleId/grants",
  operationId: "roles.updateGrants",
  summary: "Edit what a role grants",
  description:
    `${reasonNote} Refused with a 409 when it would put a person in a segregation-of-duties conflict (the message names the pair), ` +
    "when the caller holds the role, or when it limits a grant to a part of the company that assignments have no target for. " +
    "An unchanged edit writes nothing.",
  tag: "roles",
  guard: roleManageGuard,
  request: { params: { roleId: "The role to edit" }, body: updateRoleGrantsSchema },
  responses: { 200: { description: "Saved.", schema: z.object({ item: roleItem, revokedOverrides }) } },
  errors: [409],
});

describeRoute({
  method: "patch",
  path: "/api/settings/roles/:roleId/mfa",
  operationId: "roles.setMfa",
  summary: "Require (or stop requiring) two-factor authentication of a role",
  description: `${reasonNote} Holders are notified; one without a factor is held to the set-up page from their next request. Super Admin, Payroll Admin and copies of them always require it: switching them off is a 409.`,
  tag: "roles",
  guard: roleManageGuard,
  request: { params: { roleId: "The role" }, body: setRoleMfaSchema },
  responses: { 200: { description: "Saved.", schema: itemOf(roleItem) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/settings/roles/:roleId/deactivate",
  operationId: "roles.deactivate",
  summary: "Deactivate a role",
  description: `${reasonNote} A role people still hold is a 409 with the count.`,
  tag: "roles",
  guard: roleManageGuard,
  request: { params: { roleId: "The role" }, body: roleStatusChangeSchema },
  responses: { 200: { description: "Deactivated.", schema: itemOf(roleItem) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/settings/roles/:roleId/reactivate",
  operationId: "roles.reactivate",
  summary: "Reactivate a role",
  description: reasonNote,
  tag: "roles",
  guard: roleManageGuard,
  request: { params: { roleId: "The role" }, body: roleStatusChangeSchema },
  responses: { 200: { description: "Active again.", schema: itemOf(roleItem) } },
});

const userRoleItem = row({
  id: z.string(),
  userId: z.string(),
  roleId: z.string(),
  roleCode: z.string(),
  roleName: z.string(),
  scopeEntityId: z.string().nullable(),
  scopeBranchId: z.string().nullable(),
  scopeDepartmentId: z.string().nullable(),
  grantedBy: z.string(),
  grantedAt: isoTimestamp,
});

describeRoute({
  method: "post",
  path: "/api/settings/users/:id/roles",
  operationId: "roles.assign",
  summary: "Give a user a role",
  description:
    `${reasonNote} A role that holds a limited grant needs exactly one target (entity, branch or department). ` +
    "409 when you assign yourself, the user already holds it with the same scope, or it would create a segregation-of-duties conflict. " +
    "Only someone who can manage roles may hand out a role that itself manages roles (403).",
  tag: "roles",
  guard: roleAssignGuard,
  request: { params: { id: "The user's id" }, body: assignRoleSchema },
  responses: { 201: { description: "Assigned.", schema: z.object({ item: userRoleItem, revokedOverrides }) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/settings/users/:id/roles/:userRoleId/revoke",
  operationId: "roles.revoke",
  summary: "Take a role away from a user",
  description:
    `A POST rather than a DELETE because the reason travels in the body. ${reasonNote} ` +
    "409 when you revoke your own, or it would remove the tenant's last active Super Admin.",
  tag: "roles",
  guard: roleAssignGuard,
  request: { params: { id: "The user's id", userRoleId: "The assignment's id" }, body: revokeRoleSchema },
  responses: { 200: { description: "Revoked.", schema: okBody.extend({ revokedOverrides }) } },
  errors: [409],
});

// ─── Individual user permissions (spec 78, RBAC-OVR-1) ───────────────────────────────────────────

const overrideScope = z.enum(OVERRIDE_ALLOW_SCOPES);
const permissionTarget = z.object({
  kind: z.enum(["entity", "branch", "department"]),
  id: z.string(),
  name: z.string().nullable(),
});
const overrideReviewRow = row({
  id: z.string().describe("The override id — what confirm and revoke act on."),
  userId: z.string(),
  userName: z.string(),
  userEmail: z.string(),
  permission: z.string(),
  effect: z.enum(["allow", "deny"]),
  scope: overrideScope.nullable(),
  target: z.string().nullable(),
  reason: z.string(),
  createdBy: z.string(),
  createdAt: isoTimestamp,
  lastConfirmedAt: isoTimestamp.nullable(),
  lastConfirmedBy: z.string().nullable(),
});
const userPermissions = z.object({
  user: row({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    status: z.string(),
    role: z.string().describe("The primary role label. It carries no authority."),
    employee: z.object({ id: z.string(), code: z.string(), name: z.string() }).nullable(),
  }),
  roles: z.array(row({ id: z.string(), roleName: z.string(), scope: z.string().nullable() })),
  permissions: z.array(
    row({
      permission: z.string(),
      category: z.enum(PERMISSION_CATEGORIES),
      description: z.string(),
      inherited: z.object({
        scope,
        sources: z.array(z.object({ roleName: z.string(), scope, target: z.string().nullable() })),
      }),
      override: row({
        id: z.string(),
        effect: z.enum(["allow", "deny"]),
        scope: overrideScope.nullable(),
        target: permissionTarget.nullable(),
        reason: z.string(),
        createdBy: z.string(),
        createdAt: isoTimestamp,
      }).nullable(),
      effective: z.object({ scope }),
      eligibility: z.object({
        allow: z.boolean(),
        deny: z.boolean(),
        allowScopes: z.array(overrideScope),
        lockedReason: z.string().nullable(),
      }),
      noEffect: z.boolean().describe("The override changes nothing today (an Allow the roles already cover, a Deny of something not held)."),
    }),
  ),
  targets: z.object({
    entities: z.array(z.object({ id: z.string(), name: z.string() })),
    branches: z.array(z.object({ id: z.string(), name: z.string(), legalEntityId: z.string() })),
    departments: z.array(z.object({ id: z.string(), name: z.string() })),
  }),
  fingerprint: z.string().describe("Send it back with a change: a save made from a stale view is refused with 409."),
  editable: z.boolean(),
  notEditableReason: z.string().nullable(),
});
const savedUserPermissions = userPermissions.extend({ notified: z.boolean().describe("Whether the person was sent an in-app notice.") });

const overrideRules =
  "Only keys the central policy marks eligible may be set: protected keys (users and security, role administration, audit, " +
  "payroll and bank changes) cannot be overridden, protected fields use field grants, and some keys are Deny only or Allow only. " +
  "An Allow never reaches beyond the administrator's own access, by placement. You cannot change your own permissions (403), " +
  "nor a role administrator's unless you could revoke their roles (403). Changes apply on the person's next request.";

describeRoute({
  method: "get",
  path: "/api/settings/users/:id/permissions",
  operationId: "userPermissions.get",
  summary: "One user's inherited, individual and effective permissions",
  description:
    "Every permission with what the user's roles give (and which roles), any active individual Allow or Deny, the effective result " +
    "every route enforces, what may be set per person, and the places an Allow can be limited to. Another company's user is a 404.",
  tag: "roles",
  guard: roleManageGuard,
  request: { params: { id: "The user's id" } },
  responses: { 200: { description: "The user's permissions.", schema: userPermissions } },
});

describeRoute({
  method: "put",
  path: "/api/settings/users/:id/permissions",
  operationId: "userPermissions.save",
  summary: "Change a user's individual permissions",
  description:
    `Each change sets one permission to inherit (no override), allow (with a scope, and a target for a legal entity, branch or department) or deny. ` +
    `All changes are saved together or not at all, with one reason. ${overrideRules} ` +
    "409 when the permissions changed since they were read (stale fingerprint), when it would create a segregation-of-duties conflict, " +
    "or when it would leave an open approval waiting on someone who could no longer approve it.",
  tag: "roles",
  guard: roleManageGuard,
  request: {
    params: { id: "The user's id" },
    body: saveUserPermissionsSchema,
    example: {
      reason: "Can update their own contact details; document uploads paused during the records audit",
      fingerprint: "the-fingerprint-from-the-last-read",
      changes: [
        { permission: "employee:write", mode: "allow", scope: "self" },
        { permission: "document:upload", mode: "deny" },
        { permission: "document:view", mode: "allow", scope: "branch", targetId: "example-branch-id" },
        { permission: "report:view", mode: "inherit" },
      ],
    },
  },
  responses: { 200: { description: "Saved; the user's permissions as they are now.", schema: savedUserPermissions } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/settings/users/:id/permissions/reset",
  operationId: "userPermissions.reset",
  summary: "Reset a user to their role defaults",
  description:
    `Revokes every active individual override (the history is kept). ${reasonNote} You cannot reset your own (403). ` +
    "409 when the permissions changed since they were read, or an open approval would be left without an eligible approver.",
  tag: "roles",
  guard: roleManageGuard,
  request: {
    params: { id: "The user's id" },
    body: resetUserPermissionsSchema,
    example: { reason: "Back to the standard Employee access after the audit", fingerprint: "the-fingerprint-from-the-last-read" },
  },
  responses: { 200: { description: "Reset; the user's permissions as they are now.", schema: savedUserPermissions } },
  errors: [409],
});

describeRoute({
  method: "get",
  path: "/api/settings/users/:id/permissions/history",
  operationId: "userPermissions.history",
  summary: "A user's individual permission history",
  description: "Every override the user has had, newest first, including ended ones and why they ended. Rows are never deleted.",
  tag: "roles",
  guard: roleManageGuard,
  request: { params: { id: "The user's id" } },
  responses: {
    200: {
      description: "Newest first.",
      schema: itemsOf(
        row({
          id: z.string(),
          permission: z.string(),
          effect: z.enum(["allow", "deny"]),
          scope: overrideScope.nullable(),
          target: permissionTarget.nullable(),
          reason: z.string(),
          createdBy: z.string(),
          createdAt: isoTimestamp,
          revokedAt: isoTimestamp.nullable(),
          revokedBy: z.string().nullable(),
          revokeReason: z.string().nullable(),
          endReason: z.enum(["changed", "reset", "revoked", "access_review", "revalidation"]).nullable(),
        }),
      ),
    },
  },
});

// ─── Access review ───────────────────────────────────────────────────────────────────────────────

describeRoute({
  method: "get",
  path: "/api/settings/access-review",
  operationId: "accessReview.list",
  summary: "Role assignments that carry a sensitive permission",
  tag: "access-review",
  guard: roleManageGuard,
  responses: {
    200: {
      description: "One row per sensitive assignment.",
      schema: z.object({
        items: z.array(
          row({
            id: z.string().describe("The assignment id — what confirm and revoke act on."),
            userId: z.string(),
            userName: z.string(),
            userEmail: z.string(),
            roleId: z.string(),
            roleName: z.string(),
            scope: z.string().nullable(),
            sensitivePermissions: z.array(z.string()),
            grantedBy: z.string(),
            grantedAt: isoTimestamp,
            lastConfirmedAt: isoTimestamp.nullable(),
            lastConfirmedBy: z.string().nullable(),
          }),
        ),
        overrides: z.array(overrideReviewRow).describe("Active individual permission overrides to review (spec 78): every active Allow and Deny (RBAC-OVR-1)."),
      }),
    },
  },
});

describeRoute({
  method: "post",
  path: "/api/settings/access-review/:userRoleId/confirm",
  operationId: "accessReview.confirm",
  summary: "Confirm an assignment is still right",
  description: "The note is optional. You cannot confirm your own access (409).",
  tag: "access-review",
  guard: roleManageGuard,
  request: { params: { userRoleId: "The assignment's id" }, body: confirmAccessSchema },
  responses: { 200: { description: "Confirmed.", schema: okBody } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/settings/access-review/overrides/:overrideId/confirm",
  operationId: "accessReview.confirmOverride",
  summary: "Confirm an individual permission is still right",
  description: `${reasonNote} You cannot confirm your own access (403).`,
  tag: "access-review",
  guard: roleManageGuard,
  request: { params: { overrideId: "The override's id" }, body: overrideReviewSchema, example: { reason: "Still needed for the branch records project" } },
  responses: { 200: { description: "Confirmed.", schema: okBody } },
});

describeRoute({
  method: "post",
  path: "/api/settings/access-review/overrides/:overrideId/revoke",
  operationId: "accessReview.revokeOverride",
  summary: "Revoke an individual permission from the review",
  description: `${reasonNote} The person goes back to their role default for that permission; the history is kept. 409 when an open approval would be left without an eligible approver.`,
  tag: "access-review",
  guard: roleManageGuard,
  request: { params: { overrideId: "The override's id" }, body: overrideReviewSchema, example: { reason: "The project that needed it has ended" } },
  responses: { 200: { description: "Revoked.", schema: okBody } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/settings/access-review/:userRoleId/revoke",
  operationId: "accessReview.revoke",
  summary: "Revoke an assignment from the review",
  description: reasonNote,
  tag: "access-review",
  guard: roleManageGuard,
  request: { params: { userRoleId: "The assignment's id" }, body: revokeRoleSchema },
  responses: { 200: { description: "Revoked.", schema: okBody.extend({ revokedOverrides }) } },
  errors: [409],
});

// ─── Audit log ───────────────────────────────────────────────────────────────────────────────────

const auditGuard: RouteGuard = { kind: "tenant", permission: "audit:read" };

describeRoute({
  method: "get",
  path: "/api/settings/audit/options",
  operationId: "audit.options",
  summary: "Filter choices for the audit log",
  tag: "audit",
  guard: auditGuard,
  responses: {
    200: {
      description: "Actors, actions, record types and sources that can be filtered on.",
      schema: z.object({
        actors: z.array(z.object({ id: z.string(), name: z.string() })),
        actions: z.array(z.string()),
        recordTypes: z.array(z.object({ type: z.string(), label: z.string() })),
        sources: z.array(z.enum(["web", "api", "job", "device", "system"])),
      }),
    },
  },
});

describeRoute({
  method: "get",
  path: "/api/settings/audit",
  operationId: "audit.list",
  summary: "The tenant's audit log",
  description:
    "Newest first; `pageSize` is one of 10, 25, 50. Protected fields are redacted at read time. Every filter is optional and a stale value falls back to \"no filter\"; " +
    "`from` and `to` are calendar days in the tenant's timezone, inclusive.",
  tag: "audit",
  guard: auditGuard,
  request: { query: settingsAuditQuerySchema },
  responses: {
    200: {
      description: "One page.",
      schema: pageOf(
        row({
          id: z.string(),
          createdAt: isoTimestamp,
          action: z.string(),
          actor: z.string(),
          record: z.string(),
          changes: z.array(z.object({ label: z.string(), from: z.string().nullable(), to: z.string().nullable() })),
          reason: z.string().nullable(),
          recordType: z.string(),
          recordId: z.string(),
          source: z.enum(["web", "api", "job", "device", "system"]).nullable(),
          ip: z.string().nullable(),
          userAgent: z.string().nullable(),
          correlationId: z.string().nullable(),
        }),
      ),
    },
  },
});

describeRoute({
  method: "get",
  path: "/api/settings/audit/export",
  operationId: "audit.export",
  summary: "Download the audit log as CSV",
  description:
    "Same filters as the list, without paging. Everything that can fail (the row cap, recording the export itself) happens before the first byte, " +
    "so a refusal is a normal JSON error. Over 50,000 rows is a 413: narrow the filters. Cells that start like a formula are neutralised; the file starts with a UTF-8 BOM.",
  tag: "audit",
  guard: { kind: "tenant", permission: "audit:export" },
  request: { query: settingsAuditQuerySchema },
  responses: { 200: { description: "A CSV file (`Content-Disposition: attachment`).", contentType: "text/csv", schema: z.string() } },
  errors: [413],
});

// ─── Security policy and sign-in controls (spec 31) ──────────────────────────────────────────────

const securityPolicy = z.object({
  lockoutMinutes: z.number().int().describe("How long five failed sign-ins lock an account."),
  idleTimeoutMinutes: z.number().int().describe("How long a session may sit idle before it must sign in again (about 15 minutes of granularity)."),
  maxDelegationDays: z.number().int().describe("The longest an approver may delegate their approvals for, in days (default 30)."),
});

describeRoute({
  method: "get",
  path: "/api/settings/security-policy",
  operationId: "securityPolicy.get",
  summary: "The company's security policy",
  tag: "settings",
  guard: settingsGuard,
  responses: { 200: { description: "The policy.", schema: z.object({ policy: securityPolicy }) } },
});

describeRoute({
  method: "put",
  path: "/api/settings/security-policy",
  operationId: "securityPolicy.update",
  summary: "Change the security policy",
  description:
    "The sign-in rules apply from the next failed sign-in and the next session refresh; the longest delegation of approvals (days) from the next delegation made. An unchanged save writes no audit row.",
  tag: "settings",
  guard: settingsGuard,
  request: { body: securityPolicySchema },
  responses: { 200: { description: "Saved.", schema: z.object({ policy: securityPolicy }) } },
});

describeRoute({
  method: "post",
  path: "/api/settings/users/:id/resend-invite",
  operationId: "users.resendInvite",
  summary: "Resend an invite",
  description:
    "Emails a still-invited user a fresh single-use link; the previous one stops working. Audited. A user who has already accepted, " +
    "or is disabled, is a 409. At most five invites per person per hour (429).",
  tag: "users",
  guard: settingsGuard,
  request: { params: { id: "The user's id" } },
  responses: { 200: { description: "Sent.", schema: itemOf(settingsUser) } },
  errors: [409, 429],
});

describeRoute({
  method: "delete",
  path: "/api/settings/users/:id/sessions",
  operationId: "users.revokeSessions",
  summary: "Sign a user out of every device",
  description: "Revokes all of the user's sessions without disabling them. Audited as `session.revoke` against the user, with the admin as actor.",
  tag: "users",
  guard: settingsGuard,
  request: { params: { id: "The user's id" } },
  responses: { 200: { description: "Revoked.", schema: z.object({ revoked: z.number().int() }) } },
});

// ─── Employee groups (spec 50) ──────────────────────────────────────────────────────────────────
const groupGuard: RouteGuard = { kind: "tenant", permission: "policy:configure" };
const employeeGroupItem = row({
  id: z.string(), code: z.string(), name: z.string(), status: z.enum(["active", "inactive"]), memberCount: z.number().int(), createdAt: isoTimestamp,
});
const employeeGroupMember = row({
  membershipId: z.string(), employeeId: z.string(), employeeCode: z.string(), employeeName: z.string(),
  departmentName: z.string().nullable(), branchName: z.string().nullable(), designationName: z.string().nullable(),
  effectiveFrom: z.string(), effectiveTo: z.string().nullable(), state: z.enum(["current", "future", "ended", "cancelled"]),
});
const employeeGroupEmployeeOption = row({
  id: z.string(), code: z.string(), name: z.string(), departmentId: z.string().nullable(), departmentName: z.string().nullable(),
  branchId: z.string().nullable(), branchName: z.string().nullable(), designationId: z.string().nullable(), designationName: z.string().nullable(),
  groupId: z.string().nullable(), groupName: z.string().nullable(),
});

describeRoute({ method: "get", path: "/api/settings/employee-groups", operationId: "employeeGroups.list", summary: "List employee policy groups", tag: "policies", guard: groupGuard,
  responses: { 200: { description: "Groups with current member counts.", schema: z.object({ items: z.array(employeeGroupItem) }) } },
});
describeRoute({ method: "post", path: "/api/settings/employee-groups", operationId: "employeeGroups.create", summary: "Create an employee policy group", tag: "policies", guard: groupGuard,
  request: { body: employeeGroupCreateSchema, fieldExamples: { code: "FIELD_TEAM", name: "Field Team" } },
  responses: { 201: { description: "Created.", schema: itemOf(employeeGroupItem) } }, errors: [409],
});
describeRoute({ method: "patch", path: "/api/settings/employee-groups/:id", operationId: "employeeGroups.update", summary: "Edit an employee policy group", tag: "policies", guard: groupGuard,
  request: { params: { id: "The employee group id" }, body: employeeGroupUpdateSchema, fieldExamples: { name: "Field Operations" } },
  responses: { 200: { description: "Saved.", schema: itemOf(employeeGroupItem) } }, errors: [404],
});
describeRoute({ method: "post", path: "/api/settings/employee-groups/:id/deactivate", operationId: "employeeGroups.deactivate", summary: "Deactivate an employee policy group", tag: "policies", guard: groupGuard,
  request: { params: { id: "The employee group id" }, body: employeeGroupStatusSchema, fieldExamples: { changeReason: "The seasonal team has closed" } },
  responses: { 200: { description: "Deactivated; memberships remain in history.", schema: itemOf(employeeGroupItem) } }, errors: [404],
});
describeRoute({ method: "post", path: "/api/settings/employee-groups/:id/reactivate", operationId: "employeeGroups.reactivate", summary: "Reactivate an employee policy group", tag: "policies", guard: groupGuard,
  request: { params: { id: "The employee group id" }, body: employeeGroupStatusSchema, fieldExamples: { changeReason: "The seasonal team is active again" } },
  responses: { 200: { description: "Reactivated.", schema: itemOf(employeeGroupItem) } }, errors: [404],
});
describeRoute({ method: "get", path: "/api/settings/employee-groups/employee-options", operationId: "employeeGroups.employeeOptions", summary: "Search employees for group assignment", tag: "policies", guard: groupGuard,
  request: { query: employeeGroupEmployeeQuerySchema },
  responses: { 200: { description: "Active workforce matches; department, branch and designation filters are supported.", schema: z.object({ items: z.array(employeeGroupEmployeeOption) }) } }, errors: [400],
});
describeRoute({ method: "get", path: "/api/settings/employee-groups/:id/members", operationId: "employeeGroups.members", summary: "List current group members", tag: "policies", guard: groupGuard,
  request: { params: { id: "The employee group id" } },
  responses: { 200: { description: "Current members and their effective dates.", schema: z.object({ items: z.array(employeeGroupMember) }) } }, errors: [404],
});
describeRoute({ method: "get", path: "/api/settings/employee-groups/:id/history", operationId: "employeeGroups.history", summary: "View group membership and audit history", tag: "policies", guard: groupGuard,
  request: { params: { id: "The employee group id" } },
  responses: { 200: { description: "Historical membership ranges and recent audit events.", schema: z.object({ memberships: z.array(employeeGroupMember), audit: z.array(row({ id: z.string(), action: z.string(), actor: z.string(), reason: z.string().nullable(), createdAt: isoTimestamp })) }) } }, errors: [404],
});
describeRoute({ method: "post", path: "/api/settings/employee-groups/:id/members", operationId: "employeeGroups.assign", summary: "Assign or transfer employees to a group", tag: "policies", guard: groupGuard,
  request: { params: { id: "The employee group id" }, body: employeeGroupAssignmentSchema, fieldExamples: { employeeIds: ["clx8employee001"], effectiveFrom: "2026-12-08", effectiveTo: null, changeReason: "Team policy assignment" } },
  responses: { 201: { description: "Memberships created; existing memberships end on the previous day when transferred.", schema: z.object({ assigned: z.number().int(), transferred: z.number().int() }) } }, errors: [400, 404, 409],
});
describeRoute({ method: "post", path: "/api/settings/employee-groups/:id/members/:membershipId/end", operationId: "employeeGroups.endMembership", summary: "End an employee's group membership", tag: "policies", guard: groupGuard,
  request: { params: { id: "The group id", membershipId: "The membership row id" }, body: employeeGroupMemberEndSchema, fieldExamples: { effectiveFrom: "2026-12-31", changeReason: "Employee moved to another policy group" } },
  responses: { 200: { description: "Membership ended; its history row remains.", schema: okBody } }, errors: [400, 404, 409],
});

// ─── Policies (spec 33) ──────────────────────────────────────────────────────────────────────────

const policyGuard: RouteGuard = { kind: "tenant", permission: ["policy:configure", "leave:policy"] };
const leaveGuard: RouteGuard = { kind: "tenant", permission: "leave:policy" };
const leaveType = row({ id: z.string(), code: z.string(), name: z.string(), category: leaveTypeInput.shape.category, paid: z.boolean(), unit: leaveTypeInput.shape.unit, status: z.enum(["active", "inactive"]), createdAt: isoTimestamp, updatedAt: isoTimestamp });

describeRoute({ method: "get", path: "/api/settings/leave-types", operationId: "leaveTypes.list", summary: "List and search the company's leave types", tag: "policies", guard: leaveGuard, request: { query: leaveTypeQuery }, responses: { 200: { description: "Active and inactive leave types.", schema: itemsOf(leaveType) } } });
describeRoute({ method: "get", path: "/api/settings/leave-document-types", operationId: "leaveDocumentTypes.list", summary: "Document types available for leave rules", description: "Returns active, non-sensitive document types only.", tag: "policies", guard: leaveGuard, responses: { 200: { description: "Available document types.", schema: itemsOf(row({ id: z.string(), name: z.string() })) } } });
describeRoute({ method: "post", path: "/api/settings/leave-types", operationId: "leaveTypes.create", summary: "Create a leave type", description: "Codes are unique within this company. Unit and identity fields stay fixed after creation.", tag: "policies", guard: leaveGuard, request: { body: leaveTypeInput, fieldExamples: { code: "STUDY", name: "Study Leave", category: "other", paid: true, unit: "day" } }, responses: { 201: { description: "Leave type created.", schema: itemOf(leaveType) } }, errors: [400, 409] });
describeRoute({ method: "patch", path: "/api/settings/leave-types/:id", operationId: "leaveTypes.update", summary: "Rename a leave type", tag: "policies", guard: leaveGuard, request: { params: { id: "The leave type id" }, body: leaveTypeEdit, fieldExamples: { name: "Study and Examination Leave" } }, responses: { 200: { description: "Leave type renamed.", schema: itemOf(leaveType) } }, errors: [400, 404] });
describeRoute({ method: "post", path: "/api/settings/leave-types/:id/activate", operationId: "leaveTypes.activate", summary: "Reactivate a leave type", tag: "policies", guard: leaveGuard, request: { params: { id: "The leave type id" } }, responses: { 200: { description: "Leave type activated without altering history.", schema: itemOf(leaveType) } }, errors: [404] });
describeRoute({ method: "post", path: "/api/settings/leave-types/:id/deactivate", operationId: "leaveTypes.deactivate", summary: "Deactivate a leave type", description: "The identity and historical policy references remain available.", tag: "policies", guard: leaveGuard, request: { params: { id: "The leave type id" } }, responses: { 200: { description: "Leave type deactivated.", schema: itemOf(leaveType) } }, errors: [404] });

const policyScopeType = z.enum(["none", "entity", "branch", "group"]);

const policyVersionItem = row({
  id: z.string(),
  policyType: z.string(),
  scopeType: policyScopeType,
  scopeId: z.string().nullable().describe("The entity, branch or group; null for the whole company."),
  scopeLabel: z.string(),
  version: z.number().int(),
  effectiveFrom: z.string().describe("A calendar day, `YYYY-MM-DD`."),
  effectiveTo: z.string().nullable().describe("Null while the version is open-ended (the latest one)."),
  config: z.record(z.string(), z.unknown()),
  summary: z.string().describe("The type's one-line description of this config."),
  status: z.enum(POLICY_VERSION_STATUSES),
  inForce: z.boolean().describe("Published, and its range contains today in the tenant's time zone."),
  changeReason: z.string(),
  createdBy: z.string(),
  approvedBy: z.string().nullable(),
  createdAt: isoTimestamp,
});

const policyTypeSummary = row({
  type: z.string(),
  label: z.string(),
  scopes: z.array(policyScopeType),
  current: policyVersionItem.nullable().describe("The company-wide version in force today; null means built-in defaults for most types, while leave rules require configuration."),
  summary: z.string(),
  upcoming: policyVersionItem.nullable().describe("The next company-wide version, published but not yet started."),
  versionCount: z.number().int().describe("Published versions across every scope."),
  hasDraft: z.boolean(),
});

describeRoute({
  method: "get",
  path: "/api/settings/policies",
  operationId: "policies.list",
  summary: "The policy types, each with the version in force today",
  description: "Registered types include `leave_rules`. Holders of only `leave:policy` see the leave type alone. `today` is the date in the tenant's time zone.",
  tag: "policies",
  guard: policyGuard,
  responses: { 200: { description: "One row per policy type.", schema: z.object({ items: z.array(policyTypeSummary), today: z.string() }) } },
});

describeRoute({
  method: "get",
  path: "/api/settings/policies/:type",
  operationId: "policies.get",
  summary: "One policy type: its form, defaults and every version",
  description:
    "`jsonSchema` is the type's config schema as JSON Schema; the New version form is built from it. `versions` covers every scope, newest effective date first, drafts included. `leave:policy` alone grants access only to `leave_rules`.",
  tag: "policies",
  guard: policyGuard,
  request: { params: { type: "The policy type, e.g. `employee_id_format`" } },
  responses: {
    200: {
      description: "The type.",
      schema: z.object({
        type: policyTypeSummary,
        jsonSchema: z.record(z.string(), z.unknown()),
        defaults: z.record(z.string(), z.unknown()),
        versions: z.array(policyVersionItem),
        scopeOptions: z.object({
          entities: z.array(z.object({ id: z.string(), name: z.string() })),
          branches: z.array(z.object({ id: z.string(), name: z.string(), legalEntityId: z.string() })),
          groups: z.array(z.object({ id: z.string(), code: z.string(), name: z.string() })),
        }),
        today: z.string(),
      }),
    },
  },
});

describeRoute({
  method: "post",
  path: "/api/settings/policies/:type/preview",
  operationId: "policies.preview",
  summary: "Preview a version without saving it",
  description:
    "Read-only. Compares the config with the version it would replace (or the type's defaults) and says from when it applies. " +
    "A problem a publish would hit — a closed period, a later version already starting — comes back in `issues`, not as an error; an invalid config is a 400 with the setting named.",
  tag: "policies",
  guard: policyGuard,
  request: { params: { type: "The policy type" }, body: policyPreviewSchema, fieldExamples: policyConfigExample },
  responses: {
    200: {
      description: "The comparison.",
      schema: z.object({
        scopeLabel: z.string(),
        effectiveFrom: z.string(),
        basis: z.enum(["version", "defaults"]),
        replaces: z.object({ version: z.number().int(), effectiveFrom: z.string(), closesOn: z.string() }).nullable(),
        changes: z.array(z.object({ field: z.string(), from: z.unknown(), to: z.unknown() })),
        retroactive: z.boolean(),
        retroactiveDays: z.number().int(),
        issues: z.array(z.string()),
        canPublish: z.boolean(),
        attendancePeriod: z
          .object({
            currentCycleStartDay: z.number().int(),
            newCycleStartDay: z.number().int(),
            changesCycle: z.boolean(),
            transition: z.object({ start: z.string(), end: z.string() }).nullable(),
            nextPeriod: z.object({ start: z.string(), end: z.string() }).nullable(),
            plannedLockDate: z.string().nullable(),
            nextEligibleDate: z.string().nullable(),
          })
          .nullable(),
      }),
    },
  },
});

describeRoute({
  method: "get",
  path: "/api/settings/policies/versions/:id/end-impact",
  operationId: "policies.endImpact",
  summary: "Preview what ending an attendance policy version would leave uncovered",
  description:
    "Read-only. For the latest published version of an attendance type, and a stop date (the first day it no longer applies). " +
    "Counts employees from current assignments (an estimate, labelled as such); attendance periods report uncovered days without counting people. " +
    "A date that can't be used comes back in `issues`, not as an error.",
  tag: "policies",
  guard: policyGuard,
  request: { params: { id: "The version's id" }, query: policyEndImpactQuerySchema },
  responses: {
    200: {
      description: "The impact.",
      schema: z.object({
        endsOn: z.string(),
        scopeLabel: z.string(),
        affectedEmployees: z.number().int().nullable(),
        webAttendanceEmployees: z.number().int().nullable(),
        uncoveredFrom: z.string().nullable(),
        uncoveredTo: z.string().nullable(),
        warnings: z.array(z.string()),
        issues: z.array(z.string()),
      }),
    },
  },
  errors: [404, 409],
});

describeRoute({
  method: "post",
  path: "/api/settings/policies/:type/drafts",
  operationId: "policies.createDraft",
  summary: "Start a new version as a draft",
  description:
    "A draft has no authority until published. One draft at a time per scope (409). The config is checked against the type's strict schema; a failure names the setting, e.g. `config.prefix`. " +
    "The reason is required and kept on the audit row.",
  tag: "policies",
  guard: policyGuard,
  request: { params: { type: "The policy type" }, body: policyDraftSchema, example: leaveDraftExample },
  responses: { 201: { description: "Created.", schema: itemOf(policyVersionItem) } },
  errors: [409],
});

describeRoute({
  method: "patch",
  path: "/api/settings/policies/versions/:id",
  operationId: "policies.updateDraft",
  summary: "Edit a draft",
  description: "Drafts only: a published version is never edited in place (409). The scope is fixed when the draft is created. An unchanged save writes no audit row.",
  tag: "policies",
  guard: policyGuard,
  request: { params: { id: "The draft's id" }, body: policyDraftEditSchema, fieldExamples: policyConfigExample },
  responses: { 200: { description: "Saved.", schema: itemOf(policyVersionItem) } },
  errors: [409],
});

describeRoute({
  method: "delete",
  path: "/api/settings/policies/versions/:id",
  operationId: "policies.discardDraft",
  summary: "Discard a draft",
  description: "Drafts only: a published version is never deleted (409). Audited as `policy.discard`.",
  tag: "policies",
  guard: policyGuard,
  request: { params: { id: "The draft's id" } },
  responses: { 200: { description: "Discarded.", schema: okBody } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/settings/policies/versions/:id/publish",
  operationId: "policies.publish",
  summary: "Publish a draft",
  description:
    "Makes the draft the version in force from its effective date and closes the scope's previous version the day before, in one transaction with a `policy.publish` audit row (old and new config, and the reason). " +
    "A date inside, or before the end of, a closed attendance or payroll period is refused with the period named (409), as is a date on or before the day the latest version already started. " +
    "A future-dated publish leaves the current version in force until its date. `leave_rules` additionally requires `leave:policy`; other types keep `policy:configure`.",
  tag: "policies",
  guard: policyGuard,
  request: { params: { id: "The draft's id" } },
  responses: { 200: { description: "Published.", schema: itemOf(policyVersionItem) } },
  errors: [409],
});

describeRoute({
  method: "post",
  path: "/api/settings/policies/versions/:id/cancel",
  operationId: "policies.cancelVersion",
  summary: "Cancel a scheduled policy version",
  description:
    "Withdraws a published version that has not started yet (its start date is after today in the tenant's time zone). The row, its number and its history are kept; " +
    "it stops occupying dates. If the version before it ended the day this one began, that version runs again until the next version (or without end). " +
    "A closed attendance or payroll period is refused (409). Audited as `policy.cancel` with the reason.",
  tag: "policies",
  guard: policyGuard,
  request: { params: { id: "The scheduled version's id" }, body: policyCancelSchema },
  responses: { 200: { description: "Cancelled.", schema: itemOf(policyVersionItem) } },
  errors: [400, 404, 409],
});

describeRoute({
  method: "post",
  path: "/api/settings/policies/versions/:id/replace",
  operationId: "policies.replaceVersion",
  summary: "Correct a scheduled policy version",
  description:
    "Cancels a scheduled (not yet started) version and publishes its replacement with the new settings and start date, in one transaction. " +
    "If the replacement is refused, nothing changes and the original stays in force. Audited as the cancellation plus a `policy.publish` row.",
  tag: "policies",
  guard: policyGuard,
  request: { params: { id: "The scheduled version's id" }, body: policyReplaceSchema, fieldExamples: policyConfigExample },
  responses: { 200: { description: "Replaced.", schema: itemOf(policyVersionItem) } },
  errors: [400, 404, 409],
});

describeRoute({
  method: "post",
  path: "/api/settings/policies/versions/:id/deactivate",
  operationId: "policies.deactivate",
  summary: "End the latest published policy version",
  description: "Closes the latest published version the day before this effective date. On the chosen date, the next less-specific policy may apply; if none applies, attendance evaluation reports that no policy is configured. The change and its reason are audited.",
  tag: "policies",
  guard: policyGuard,
  request: { params: { id: "The latest published version's id" }, body: policyDeactivateSchema },
  responses: { 200: { description: "Deactivated.", schema: itemOf(policyVersionItem) } },
  errors: [400, 404, 409],
});

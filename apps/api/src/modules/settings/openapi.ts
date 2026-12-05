import { z } from "zod";
import {
  assignRoleSchema,
  changeUserRoleSchema,
  cloneRoleSchema,
  confirmAccessSchema,
  inviteUserSchema,
  mfaResetSchema,
  policyDraftEditSchema,
  policyDraftSchema,
  policyPreviewSchema,
  revokeRoleSchema,
  roleStatusChangeSchema,
  securityPolicySchema,
  setRoleMfaSchema,
  settingsAuditQuerySchema,
  updateCompanySchema,
  updateRoleGrantsSchema,
} from "@hrms/shared";
import type { RouteGuard } from "../../lib/route-guard.js";
import { EMPLOYEE_ID_FORMAT_DEFAULTS } from "../../lib/policy/types/employee-id-format.js";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemOf, itemsOf, okBody, pageOf, row } from "../../openapi/common.js";

// The policy example is the only registered policy type's defaults: it is valid for that type by construction.
const policyConfigExample = { config: EMPLOYEE_ID_FORMAT_DEFAULTS };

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
  responses: { 200: { description: "Saved.", schema: itemOf(settingsUser) } },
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
  responses: { 200: { description: "Saved.", schema: itemOf(roleItem) } },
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
  responses: { 201: { description: "Assigned.", schema: itemOf(userRoleItem) } },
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
  responses: { 200: { description: "Revoked.", schema: okBody } },
  errors: [409],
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
      schema: itemsOf(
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
  path: "/api/settings/access-review/:userRoleId/revoke",
  operationId: "accessReview.revoke",
  summary: "Revoke an assignment from the review",
  description: reasonNote,
  tag: "access-review",
  guard: roleManageGuard,
  request: { params: { userRoleId: "The assignment's id" }, body: revokeRoleSchema },
  responses: { 200: { description: "Revoked.", schema: okBody } },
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

// ─── Policies (spec 33) ──────────────────────────────────────────────────────────────────────────

const policyGuard: RouteGuard = { kind: "tenant", permission: "policy:configure" };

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
  status: z.enum(["draft", "active", "superseded"]),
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
  current: policyVersionItem.nullable().describe("The company-wide version in force today; null means the built-in defaults apply."),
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
  description: "Types are registered in code; Phase 1 has `employee_id_format` only. `today` is the date in the tenant's time zone.",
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
    "`jsonSchema` is the type's config schema as JSON Schema; the New version form is built from it. `versions` covers every scope, newest effective date first, drafts included.",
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
      }),
    },
  },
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
  request: { params: { type: "The policy type" }, body: policyDraftSchema, fieldExamples: policyConfigExample },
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
    "A future-dated publish leaves the current version in force until its date.",
  tag: "policies",
  guard: policyGuard,
  request: { params: { id: "The draft's id" } },
  responses: { 200: { description: "Published.", schema: itemOf(policyVersionItem) } },
  errors: [409],
});

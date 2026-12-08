// Tenant settings: company profile and subscription, users, roles and the permission matrix, the access review, the
// audit log, the security policy and versioned policies. Roles, the matrix and the access review's sensitive
// permissions are computed from the real role templates (`role-templates.ts`) and the real "sensitive" rule, so the
// samples cannot drift from what a new tenant actually gets. The policy form schema is the one the service builds.
import { z } from "zod";
import type { ResponseSample } from "../response-samples.js";
import { PERMISSION_DESCRIPTIONS, permissionCategory } from "@hrms/shared";
import { buildAccess, can, PERMISSIONS, resolvedGrant, type AccessOverride, type Scope } from "../../lib/access/rbac.js";
import { overrideEligibility } from "../../lib/access/override-policy.js";
import { getRoleTemplate, ROLE_TEMPLATES, type RoleTemplateCode } from "../../lib/access/role-templates.js";
import { isSensitivePermission } from "../../lib/access/sensitive-permissions.js";
import { csvRow, CSV_BOM } from "../../lib/csv.js";
import { EMPLOYEE_ID_FORMAT_DEFAULTS, employeeIdFormatSchema } from "../../lib/policy/types/employee-id-format.js";
import { apiError } from "./errors.js";
import { BRANCHES, cuid, CUSTOM_ROLE, DEPARTMENTS, employeeCodeRef, LEGAL_ENTITIES, PEOPLE, roleId, TENANT, TODAY, userRoleId, type PersonKey } from "./world.js";

// ─── Roles ────────────────────────────────────────────────────────────────────────────────────────

/** Super Admin and Payroll Admin (and copies of them) always require a second factor (PLT-002). */
const MFA_MANDATORY = new Set(["super_admin", "payroll_admin"]);
const USER_COUNTS: Record<string, number> = {
  super_admin: 2, organization_admin: 0, hr_admin: 3, hr_executive: 1, payroll_admin: 1, finance_executive: 2, department_head: 4,
  manager: 9, team_lead: 6, recruiter: 0, it_asset_manager: 1, employee: 37, auditor: 1,
};

const templateRole = (code: RoleTemplateCode) => ({
  id: roleId(code),
  code,
  name: getRoleTemplate(code).name,
  isSystem: true,
  status: "active",
  basedOn: null,
  requiresMfa: MFA_MANDATORY.has(code),
  mfaMandatory: MFA_MANDATORY.has(code),
  userCount: USER_COUNTS[code] ?? 0,
});

const customRole = { id: CUSTOM_ROLE.id, code: CUSTOM_ROLE.code, name: CUSTOM_ROLE.name, isSystem: false, status: "active", basedOn: CUSTOM_ROLE.basedOn, requiresMfa: false, mfaMandatory: false, userCount: 1 };
const customGrants = getRoleTemplate("finance_executive").grants;

const ROLES = [...ROLE_TEMPLATES.map((template) => templateRole(template.code)), customRole];

const scopeIn = (grants: readonly { permission: string; scope: Scope }[], permission: string): Scope =>
  grants.find((grant) => grant.permission === permission)?.scope ?? "none";

const MATRIX_ROWS = PERMISSIONS.map((permission) => ({
  permission,
  scopes: Object.fromEntries([
    ...ROLE_TEMPLATES.map((template) => [template.code, scopeIn(template.grants, permission)]),
    [CUSTOM_ROLE.code, scopeIn(customGrants, permission)],
  ]),
}));

// ─── Users ────────────────────────────────────────────────────────────────────────────────────────

const chip = (person: PersonKey, code: string, scope: string | null = null) => ({
  id: userRoleId(person, code),
  roleId: roleId(code),
  roleCode: code,
  roleName: getRoleTemplate(code as RoleTemplateCode).name,
  scope,
});

const settingsUser = (key: PersonKey, extra: { status?: string; lastSignIn?: string | null; mfaEnrolled?: boolean; roles?: unknown[]; canAdminister?: boolean } = {}) => {
  const p = PEOPLE[key];
  return {
    id: p.userId,
    name: p.name,
    email: p.email,
    role: p.primaryRole,
    status: extra.status ?? "active",
    employee: employeeCodeRef(key),
    lastSignIn: extra.lastSignIn === undefined ? "2026-12-01T09:15:37.000Z" : extra.lastSignIn,
    roles: extra.roles ?? p.roleCodes.map((code) => chip(key, code)),
    ...(extra.mfaEnrolled === undefined ? {} : { mfaEnrolled: extra.mfaEnrolled }),
    canAdminister: extra.canAdminister ?? true,
  };
};

/** The user invited in the samples: an invited login linked to a new joiner's employee record. */
const INVITED = {
  id: cuid("user:ananya"),
  name: "Ananya Krishnan",
  email: "ananya.krishnan@acme-technologies.example",
  role: "employee",
  status: "invited",
  employee: { id: cuid("employee:ananya"), code: "EMP-0143", name: "Ananya Krishnan" },
  lastSignIn: null,
  roles: [{ id: cuid("user-role:ananya:employee"), roleId: roleId("employee"), roleCode: "employee", roleName: "Employee", scope: null }],
};

// ─── Policies ─────────────────────────────────────────────────────────────────────────────────────

const POLICY_TYPE = "employee_id_format";
const policyVersion = (fields: {
  key: string;
  scopeType: "none" | "entity" | "branch";
  scopeId: string | null;
  scopeLabel: string;
  version: number;
  effectiveFrom: string;
  effectiveTo?: string | null;
  config: Record<string, unknown>;
  status: "draft" | "active" | "superseded";
  inForce: boolean;
  changeReason: string;
  approvedBy: string | null;
  createdAt: string;
}) => ({
  id: cuid(`policy:${fields.key}`),
  policyType: POLICY_TYPE,
  scopeType: fields.scopeType,
  scopeId: fields.scopeId,
  scopeLabel: fields.scopeLabel,
  version: fields.version,
  effectiveFrom: fields.effectiveFrom,
  effectiveTo: fields.effectiveTo ?? null,
  config: fields.config,
  summary: `Codes look like ${String(fields.config.prefix)}${String(fields.config.separator)}${String(fields.config.startAt).padStart(Number(fields.config.padLength), "0")}`,
  status: fields.status,
  inForce: fields.inForce,
  changeReason: fields.changeReason,
  createdBy: "Priya Mehta",
  approvedBy: fields.approvedBy,
  createdAt: fields.createdAt,
});

const COMPANY_V1 = policyVersion({
  key: "company:v1", scopeType: "none", scopeId: null, scopeLabel: "Whole company", version: 1, effectiveFrom: "2026-04-01",
  config: EMPLOYEE_ID_FORMAT_DEFAULTS, status: "active", inForce: true, changeReason: "Company-wide employee code format at go-live", approvedBy: "Priya Mehta", createdAt: "2026-04-01T07:02:10.000Z",
});
const SINGAPORE_V1 = policyVersion({
  key: "sg:v1", scopeType: "branch", scopeId: BRANCHES.singapore.id, scopeLabel: "Branch · Singapore Office", version: 1, effectiveFrom: "2026-09-01",
  config: { ...EMPLOYEE_ID_FORMAT_DEFAULTS, prefix: "SG" }, status: "active", inForce: true, changeReason: "Singapore codes start with SG for the local payroll provider", approvedBy: "Priya Mehta", createdAt: "2026-08-25T03:40:00.000Z",
});
const COMPANY_V2_DRAFT = policyVersion({
  key: "company:v2", scopeType: "none", scopeId: null, scopeLabel: "Whole company", version: 2, effectiveFrom: "2027-01-01",
  config: { ...EMPLOYEE_ID_FORMAT_DEFAULTS, allowManualCodes: true }, status: "draft", inForce: false, changeReason: "Allow typed codes for rehires who keep their old code", approvedBy: null, createdAt: "2026-11-28T10:15:00.000Z",
});
const COMPANY_V2_PUBLISHED = { ...COMPANY_V2_DRAFT, status: "active", inForce: false, approvedBy: "Priya Mehta" };
const COMPANY_V1_DEACTIVATED = { ...COMPANY_V1, effectiveTo: "2026-12-31", status: "superseded", inForce: false };

const POLICY_SUMMARY = {
  type: POLICY_TYPE,
  label: "Employee ID format",
  scopes: ["none", "entity", "branch"],
  current: COMPANY_V1,
  summary: COMPANY_V1.summary,
  upcoming: null,
  versionCount: 2,
  hasDraft: true,
};

const GROUP_ID = cuid("employee-group:field-team");
const FIELD_TEAM_GROUP = { id: GROUP_ID, code: "FIELD_TEAM", name: "Field Team", status: "active", memberCount: 8, createdAt: "2026-12-08T08:00:00.000Z" };
const FIELD_TEAM_MEMBER = {
  membershipId: cuid("employee-group-membership:aarav"), employeeId: PEOPLE.aarav.employeeId, employeeCode: PEOPLE.aarav.code, employeeName: PEOPLE.aarav.name,
  departmentName: DEPARTMENTS.engineering.name, branchName: BRANCHES.bengaluru.name, designationName: "Field Engineer",
  effectiveFrom: "2026-12-01", effectiveTo: null, state: "current",
};

// ─── Audit ────────────────────────────────────────────────────────────────────────────────────────

const WEB = { source: "web", ip: "203.0.113.24", userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" };
const AUDIT_ROWS = [
  {
    id: cuid("audit:policy-draft"),
    createdAt: "2026-11-28T10:15:00.000Z",
    action: "policy.draft_create",
    actor: "Priya Mehta",
    record: "Policy version · Employee ID format v2",
    changes: [{ label: "allowManualCodes", from: null, to: "true" }],
    reason: "Allow typed codes for rehires who keep their old code",
    recordType: "PolicyVersion",
    recordId: COMPANY_V2_DRAFT.id,
    ...WEB,
    correlationId: "4f1c2b9e-7a3d-4e61-9b58-2d0c6e8f1a37",
  },
  {
    id: cuid("audit:role-assign"),
    createdAt: "2026-11-20T06:44:31.000Z",
    action: "user_role.assign",
    actor: "Anita Rao",
    record: "Role assignment · Kavya Nair · Auditor or Read-Only",
    changes: [{ label: "Role", from: null, to: "Auditor or Read-Only" }],
    reason: "Statutory audit for FY 2026-27, Q3",
    recordType: "UserRole",
    recordId: userRoleId("kavya", "auditor"),
    ...WEB,
    correlationId: "a83e5d10-2c4b-4f97-8e16-7b9d0c3f5a22",
  },
  {
    id: cuid("audit:login-failed"),
    createdAt: "2026-11-19T02:58:12.000Z",
    action: "auth.login_failed",
    actor: "Ishita Bose",
    record: "User · Ishita Bose",
    changes: [{ label: "reason", from: null, to: "bad_password" }],
    reason: null,
    recordType: "User",
    recordId: PEOPLE.ishita.userId,
    source: "web",
    ip: "198.51.100.42",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    correlationId: "0b6d2f84-91e3-4a5c-b7d0-3e8f1c2a9d64",
  },
];

const AUDIT_CSV_HEADER = ["Time (UTC)", "Time (company timezone)", "Actor", "Action", "Record type", "Record id", "Record", "Changes", "Reason", "Source", "IP address", "User agent", "Correlation id"];
const ISTLocal: Record<string, string> = {
  "2026-11-28T10:15:00.000Z": "2026-11-28 15:45:00",
  "2026-11-20T06:44:31.000Z": "2026-11-20 12:14:31",
  "2026-11-19T02:58:12.000Z": "2026-11-19 08:28:12",
};

// ─── Individual user permissions (spec 78) ───────────────────────────────────────────────────────
// Aarav holds the Employee template. Anita (Super Admin) allowed him to edit his own personal details and denied
// document uploads. Inherited and effective scopes are computed with the real `buildAccess` and policy.

const AARAV_OVERRIDES = [
  { id: cuid("override:aarav:employee-write"), permission: "employee:write", effect: "allow", scope: "self", createdAt: "2026-12-02T06:15:00.000Z", reason: "Can update their own personal and contact details" },
  { id: cuid("override:aarav:document-upload"), permission: "document:upload", effect: "deny", scope: null, createdAt: "2026-12-02T06:15:00.000Z", reason: "Document uploads paused during the records audit" },
] as const;
const toAccessOverride = (row: (typeof AARAV_OVERRIDES)[number]): AccessOverride => ({
  permission: row.permission,
  effect: row.effect,
  scope: row.scope,
  scopeEntityId: null,
  scopeBranchId: null,
  scopeDepartmentId: null,
});
const employeeTemplate = getRoleTemplate("employee");
const aaravAssignment = { roleStatus: "active" as const, grants: employeeTemplate.grants, scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null };
const aaravRoleAccess = buildAccess({ userId: PEOPLE.aarav.userId, employeeId: PEOPLE.aarav.employeeId, assignments: [aaravAssignment] });
const aaravEffective = buildAccess({ userId: PEOPLE.aarav.userId, employeeId: PEOPLE.aarav.employeeId, assignments: [aaravAssignment], overrides: AARAV_OVERRIDES.map(toAccessOverride) });
const AARAV_FINGERPRINT = "c2FtcGxlLXVzZXItcGVybWlzc2lvbnMtZmluZ2VycHJpbnQ";

const aaravPermissions = (overrides: readonly (typeof AARAV_OVERRIDES)[number][], effective = aaravEffective) =>
  PERMISSIONS.map((permission) => {
    const row = overrides.find((candidate) => candidate.permission === permission) ?? null;
    const inherited = can(aaravRoleAccess, permission);
    const grant = employeeTemplate.grants.find((candidate) => candidate.permission === permission);
    return {
      permission,
      category: permissionCategory(permission),
      description: PERMISSION_DESCRIPTIONS[permission],
      inherited: { scope: inherited, sources: grant && grant.scope !== "none" ? [{ roleName: employeeTemplate.name, scope: grant.scope, target: null }] : [] },
      override: row ? { id: row.id, effect: row.effect, scope: row.scope, target: null, reason: row.reason, createdBy: PEOPLE.anita.name, createdAt: row.createdAt } : null,
      effective: { scope: can(effective, permission) },
      eligibility: overrideEligibility(permission),
      noEffect: row !== null && JSON.stringify(resolvedGrant(aaravRoleAccess, permission)) === JSON.stringify(resolvedGrant(effective, permission)),
    };
  });

const aaravView = (overrides: readonly (typeof AARAV_OVERRIDES)[number][], effective = aaravEffective) => ({
  user: {
    id: PEOPLE.aarav.userId,
    name: PEOPLE.aarav.name,
    email: PEOPLE.aarav.email,
    status: "active",
    role: "employee",
    employee: { id: PEOPLE.aarav.employeeId, code: PEOPLE.aarav.code, name: PEOPLE.aarav.name },
  },
  roles: [{ id: userRoleId("aarav", "employee"), roleName: employeeTemplate.name, scope: null }],
  permissions: aaravPermissions(overrides, effective),
  targets: {
    entities: [LEGAL_ENTITIES.india, LEGAL_ENTITIES.singapore].map((entity) => ({ id: entity.id, name: entity.name })),
    branches: [BRANCHES.bengaluru, BRANCHES.pune, BRANCHES.singapore].map((branch) => ({ id: branch.id, name: branch.name, legalEntityId: branch.legalEntity.id })),
    departments: [DEPARTMENTS.engineering, DEPARTMENTS.finance, DEPARTMENTS.humanResources, DEPARTMENTS.sales].map((department) => ({ id: department.id, name: department.name })),
  },
  fingerprint: AARAV_FINGERPRINT,
  editable: true,
  notEditableReason: null,
});

const STALE_PERMISSIONS = apiError("CONFLICT", "Someone else changed these permissions while you were editing. Reload them and try again.");
const OPEN_APPROVALS = apiError(
  "CONFLICT",
  `This change would leave 1 open approval request waiting on someone who could no longer approve it (${cuid("approval-request:aarav-address")}). Reassign it under Approvals first, then try again.`,
);

export const SETTINGS_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "employeeGroups.list": { 200: { example: { items: [FIELD_TEAM_GROUP] } } },
  "employeeGroups.create": { 201: { example: { item: { ...FIELD_TEAM_GROUP, memberCount: 0 } } } },
  "employeeGroups.update": { 200: { example: { item: { ...FIELD_TEAM_GROUP, name: "Field Operations" } } } },
  "employeeGroups.deactivate": { 200: { example: { item: { ...FIELD_TEAM_GROUP, status: "inactive" } } } },
  "employeeGroups.reactivate": { 200: { example: { item: FIELD_TEAM_GROUP } } },
  "employeeGroups.employeeOptions": {
    200: { example: { items: [{ id: PEOPLE.aarav.employeeId, code: PEOPLE.aarav.code, name: PEOPLE.aarav.name, departmentId: DEPARTMENTS.engineering.id, departmentName: DEPARTMENTS.engineering.name, branchId: BRANCHES.bengaluru.id, branchName: BRANCHES.bengaluru.name, designationId: cuid("designation:field-engineer"), designationName: "Field Engineer", groupId: null, groupName: null }] } },
  },
  "employeeGroups.members": { 200: { example: { items: [FIELD_TEAM_MEMBER] } } },
  "employeeGroups.history": {
    200: { example: { memberships: [FIELD_TEAM_MEMBER], audit: [{ id: cuid("audit:field-team"), action: "employee_group.members_assigned", actor: PEOPLE.priya.name, reason: "Team policy assignment", createdAt: "2026-12-08T08:00:00.000Z" }] } },
  },
  "employeeGroups.assign": { 201: { example: { assigned: 1, transferred: 1 } } },
  "employeeGroups.endMembership": { 200: { example: { ok: true } } },
  "userPermissions.get": { 200: { example: aaravView(AARAV_OVERRIDES) } },
  "userPermissions.save": {
    200: { example: { ...aaravView(AARAV_OVERRIDES), notified: true } },
    409: {
      examples: {
        stale: { summary: "Changed by someone else since it was read", value: STALE_PERMISSIONS },
        openApprovals: { summary: "Would strand an open approval", value: OPEN_APPROVALS },
      },
    },
  },
  "userPermissions.reset": {
    200: { example: { ...aaravView([], aaravRoleAccess), notified: true } },
    409: { examples: { stale: { summary: "Changed by someone else since it was read", value: STALE_PERMISSIONS } } },
  },
  "userPermissions.history": {
    200: {
      example: {
        items: [
          ...AARAV_OVERRIDES.map((row) => ({
            id: row.id, permission: row.permission, effect: row.effect, scope: row.scope, target: null, reason: row.reason,
            createdBy: PEOPLE.anita.name, createdAt: row.createdAt, revokedAt: null, revokedBy: null, revokeReason: null, endReason: null,
          })),
          {
            id: cuid("override:aarav:document-view-pune"), permission: "document:view", effect: "allow", scope: "branch",
            target: { kind: "branch", id: BRANCHES.pune.id, name: BRANCHES.pune.name }, reason: "Covering the Pune office records for two weeks",
            createdBy: PEOPLE.anita.name, createdAt: "2026-11-10T09:00:00.000Z", revokedAt: "2026-11-24T09:00:00.000Z", revokedBy: PEOPLE.anita.name,
            revokeReason: "Cover finished", endReason: "revoked",
          },
        ],
      },
    },
  },

  // ─── Company and subscription ───────────────────────────────────────────────────────────────────

  "company.get": {
    200: {
      example: {
        company: {
          name: TENANT.name,
          slug: TENANT.slug,
          timezone: TENANT.timezone,
          address: "4th Floor, 80 Residency Road, Bengaluru, Karnataka 560025, India",
          contactEmail: "people@acme-technologies.example",
          contactPhone: "+91 80 4000 1200",
          legalEntityCount: 2,
        },
      },
    },
  },
  "company.update": {
    200: {
      example: {
        company: {
          name: TENANT.name,
          slug: TENANT.slug,
          timezone: TENANT.timezone,
          address: "4th Floor, 80 Residency Road, Bengaluru, Karnataka 560025, India",
          contactEmail: "hr.helpdesk@acme-technologies.example",
          contactPhone: "+91 80 4000 1200",
          legalEntityCount: 2,
        },
      },
    },
  },
  "subscription.get": {
    200: {
      example: {
        modules: [
          { moduleCode: "attendance", moduleName: "Attendance", effectiveStatus: "suspended", graceDaysLeft: 0, endsAt: "2026-10-31T23:59:59.000Z", seatLimit: 150, seatsUsed: 142 },
          { moduleCode: "core_hr", moduleName: "Core HR", effectiveStatus: "active", graceDaysLeft: 15, endsAt: "2027-03-31T23:59:59.000Z", seatLimit: 150, seatsUsed: 142 },
          { moduleCode: "ess", moduleName: "Employee Self-Service", effectiveStatus: "active", graceDaysLeft: 15, endsAt: "2027-03-31T23:59:59.000Z", seatLimit: null, seatsUsed: 142 },
        ],
      },
    },
  },

  // ─── Users ──────────────────────────────────────────────────────────────────────────────────────

  "users.list": {
    200: {
      example: {
        items: [
          settingsUser("anita", { lastSignIn: "2026-12-02T03:30:05.000Z", mfaEnrolled: true }),
          settingsUser("priya", { lastSignIn: "2026-12-02T04:15:37.000Z", mfaEnrolled: false }),
          settingsUser("rohan", { lastSignIn: "2026-12-01T12:02:44.000Z", mfaEnrolled: false }),
          settingsUser("kavya", { lastSignIn: "2026-11-29T05:41:19.000Z", mfaEnrolled: false }),
          settingsUser("ishita", {
            lastSignIn: "2026-11-30T08:10:52.000Z",
            mfaEnrolled: false,
            roles: [chip("ishita", "employee"), chip("ishita", "hr_executive", `Department · ${DEPARTMENTS.engineering.name}`)],
          }),
          { ...INVITED, mfaEnrolled: false },
        ],
      },
    },
  },
  "users.employeeOptions": {
    200: { example: { items: [{ id: cuid("employee:ananya"), code: "EMP-0143", name: "Ananya Krishnan" }, { id: cuid("employee:farhan"), code: "EMP-0144", name: "Farhan Qureshi" }] } },
  },
  "users.invite": { 201: { example: { item: INVITED } } },
  "users.changeRole": {
    200: { example: { item: settingsUser("rohan", { roles: [chip("rohan", "manager"), chip("rohan", "hr_admin")] }), revokedOverrides: [] } },
    409: { examples: { ownRole: { summary: "You cannot change your own role", value: apiError("CONFLICT", "You can't change your own role. Ask another Tenant Admin to do it.") } } },
  },
  "users.disable": {
    200: { example: { item: settingsUser("neha", { status: "disabled", lastSignIn: "2026-10-30T11:45:00.000Z" }) } },
    409: { examples: { self: { summary: "You cannot disable yourself", value: apiError("CONFLICT", "You can't disable your own account.") } } },
  },
  "users.resetMfa": {
    409: {
      examples: {
        ownAccount: { summary: "Your own factor", value: apiError("CONFLICT", "You can't reset your own two-factor authentication. Ask another administrator to do it.") },
        noFactor: { summary: "The person has no factor", value: apiError("CONFLICT", "This person has no two-factor authentication to reset") },
      },
    },
  },
  "users.resendInvite": {
    200: { example: { item: INVITED } },
    409: { examples: { accepted: { summary: "The invite was already accepted", value: apiError("CONFLICT", "This user has already accepted their invite.") } } },
  },
  "users.revokeSessions": { 200: { example: { revoked: 3 } } },

  // ─── Roles ──────────────────────────────────────────────────────────────────────────────────────

  "roles.list": { 200: { example: { roles: ROLES, rows: MATRIX_ROWS } } },
  "roles.assignmentOptions": {
    200: {
      example: {
        roles: ROLES.map((role) => ({
          id: role.id,
          code: role.code,
          name: role.name,
          isSystem: role.isSystem,
          needsTarget: role.code === CUSTOM_ROLE.code ? false : getRoleTemplate(role.code as RoleTemplateCode).grants.some((grant) => ["entity", "branch", "department"].includes(grant.scope)),
        })),
        entities: [LEGAL_ENTITIES.india, LEGAL_ENTITIES.singapore].map(({ id, name }) => ({ id, name })),
        branches: [BRANCHES.bengaluru, BRANCHES.pune, BRANCHES.singapore].map(({ id, name, legalEntity }) => ({ id, name, legalEntityId: legalEntity.id })),
        departments: [DEPARTMENTS.engineering, DEPARTMENTS.finance, DEPARTMENTS.humanResources, DEPARTMENTS.sales].map(({ id, name }) => ({ id, name })),
      },
    },
  },
  "roles.clone": { 201: { example: { item: { ...customRole, userCount: 0 } } } },
  "roles.updateGrants": {
    200: { example: { item: customRole, revokedOverrides: [] } },
    409: {
      examples: {
        segregationOfDuties: {
          summary: "A holder would get both halves of a segregation-of-duties pair",
          value: apiError("CONFLICT", "This would let one person both prepare and approve payroll (payroll:prepare + payroll:approve)"),
        },
        heldByCaller: { summary: "You hold this role", value: apiError("CONFLICT", "You can't edit a role you hold. Ask another Super Admin to do it.") },
      },
    },
  },
  "roles.setMfa": {
    200: { example: { item: { ...templateRole("hr_admin"), requiresMfa: true } } },
    409: { examples: { mandatory: { summary: "Super Admin and Payroll Admin always require it", value: apiError("CONFLICT", "Payroll Admin always requires two-factor authentication and cannot be switched off.") } } },
  },
  "roles.deactivate": {
    200: { example: { item: { ...templateRole("recruiter"), status: "inactive" } } },
    409: { examples: { held: { summary: "People still hold the role", value: apiError("CONFLICT", "1 user still holds IT or Asset Manager. Give them another role and take this one away first.") } } },
  },
  "roles.reactivate": { 200: { example: { item: templateRole("recruiter") } } },
  "roles.revoke": { 200: { example: { ok: true, revokedOverrides: [] } } },
  "roles.assign": {
    201: {
      example: {
        item: {
          id: userRoleId("ishita", "hr_executive"),
          userId: PEOPLE.ishita.userId,
          roleId: roleId("hr_executive"),
          roleCode: "hr_executive",
          roleName: "HR Executive",
          scopeEntityId: null,
          scopeBranchId: null,
          scopeDepartmentId: DEPARTMENTS.engineering.id,
          grantedBy: PEOPLE.anita.userId,
          grantedAt: "2026-11-21T07:30:00.000Z",
        },
        revokedOverrides: [],
      },
    },
    409: {
      examples: {
        duplicate: { summary: "Already held with the same scope", value: apiError("CONFLICT", "This user already holds that role with the same scope") },
        self: { summary: "Assigning a role to yourself", value: apiError("CONFLICT", "You can't change your own roles. Ask another Super Admin to do it.") },
      },
    },
  },

  // ─── Access review ──────────────────────────────────────────────────────────────────────────────

  "accessReview.list": {
    200: {
      example: {
        items: (
          [
            ["anita", "super_admin", null, "System", "2026-04-01T06:30:00.000Z", "2026-10-01T05:00:12.000Z", "Priya Mehta"],
            ["priya", "hr_admin", null, "Anita Rao", "2026-04-06T04:10:00.000Z", "2026-10-01T05:01:40.000Z", "Anita Rao"],
            ["sneha", "payroll_admin", null, "Anita Rao", "2026-07-01T04:00:00.000Z", null, null],
            ["kavya", "auditor", null, "Anita Rao", "2026-11-20T06:44:31.000Z", null, null],
          ] as const
        ).map(([key, code, scope, grantedBy, grantedAt, confirmedAt, confirmedBy]) => ({
          id: userRoleId(key, code),
          userId: PEOPLE[key].userId,
          userName: PEOPLE[key].name,
          userEmail: PEOPLE[key].email,
          roleId: roleId(code),
          roleName: getRoleTemplate(code).name,
          scope,
          sensitivePermissions: getRoleTemplate(code).grants.filter((grant) => grant.scope !== "none" && isSensitivePermission(grant.permission)).map((grant) => grant.permission).sort(),
          grantedBy,
          grantedAt,
          lastConfirmedAt: confirmedAt,
          lastConfirmedBy: confirmedBy,
        })),
        overrides: [
          {
            id: AARAV_OVERRIDES[0].id, userId: PEOPLE.aarav.userId, userName: PEOPLE.aarav.name, userEmail: PEOPLE.aarav.email,
            permission: AARAV_OVERRIDES[0].permission, effect: AARAV_OVERRIDES[0].effect, scope: AARAV_OVERRIDES[0].scope, target: null,
            reason: AARAV_OVERRIDES[0].reason, createdBy: PEOPLE.anita.name, createdAt: AARAV_OVERRIDES[0].createdAt, lastConfirmedAt: null, lastConfirmedBy: null,
          },
        ],
      },
    },
  },
  // Spec 78 §10: a role revoke also revalidates the person's individual overrides; one that no longer applies is named.
  "accessReview.revoke": {
    200: { example: { ok: true, revokedOverrides: [{ userId: PEOPLE.ishita.userId, permission: "document:view", rule: "its branch is no longer active" }] } },
  },
  "accessReview.confirm": {
    409: { examples: { ownAccess: { summary: "You cannot confirm your own access", value: apiError("CONFLICT", "You can't confirm your own access. Ask another Super Admin to review it.") } } },
  },

  // ─── Audit log ──────────────────────────────────────────────────────────────────────────────────

  "audit.options": {
    200: {
      example: {
        actors: [
          { id: PEOPLE.anita.userId, name: PEOPLE.anita.name },
          { id: PEOPLE.priya.userId, name: PEOPLE.priya.name },
          { id: PEOPLE.ishita.userId, name: PEOPLE.ishita.name },
        ],
        actions: ["auth.login", "auth.login_failed", "employee.create", "employee.update", "policy.draft_create", "policy.publish", "sensitive.read", "user_role.assign"],
        recordTypes: [
          { type: "Employee", label: "Employee" },
          { type: "PolicyVersion", label: "Policy version" },
          { type: "User", label: "User" },
          { type: "UserRole", label: "Role assignment" },
        ],
        sources: ["web", "api", "job", "device", "system"],
      },
    },
  },
  "audit.list": { 200: { example: { items: AUDIT_ROWS, total: 1284, page: 1, pageSize: 25 } } },
  "audit.export": {
    200: {
      example:
        CSV_BOM +
        csvRow(AUDIT_CSV_HEADER) +
        AUDIT_ROWS.map((row) =>
          csvRow([
            row.createdAt,
            ISTLocal[row.createdAt],
            row.actor,
            row.action,
            row.recordType,
            row.recordId,
            row.record,
            row.changes.map((change) => `${change.label}: ${change.from ?? "—"} → ${change.to ?? "—"}`).join("; "),
            row.reason,
            row.source,
            row.ip,
            row.userAgent,
            row.correlationId,
          ]),
        ).join(""),
    },
  },

  // ─── Security policy ────────────────────────────────────────────────────────────────────────────

  "securityPolicy.get": { 200: { example: { policy: { lockoutMinutes: 15, idleTimeoutMinutes: 30, maxDelegationDays: 30 } } } },
  "securityPolicy.update": { 200: { example: { policy: { lockoutMinutes: 30, idleTimeoutMinutes: 60, maxDelegationDays: 14 } } } },

  // ─── Policies ───────────────────────────────────────────────────────────────────────────────────

  "policies.list": { 200: { example: { items: [POLICY_SUMMARY], today: TODAY } } },
  "policies.get": {
    200: {
      example: {
        type: POLICY_SUMMARY,
        jsonSchema: z.toJSONSchema(employeeIdFormatSchema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>,
        defaults: EMPLOYEE_ID_FORMAT_DEFAULTS,
        versions: [COMPANY_V2_DRAFT, SINGAPORE_V1, COMPANY_V1],
        scopeOptions: {
          entities: [LEGAL_ENTITIES.india, LEGAL_ENTITIES.singapore].map(({ id, name }) => ({ id, name })),
          branches: [BRANCHES.bengaluru, BRANCHES.pune, BRANCHES.singapore].map(({ id, name, legalEntity }) => ({ id, name, legalEntityId: legalEntity.id })),
          groups: [],
        },
        today: TODAY,
      },
    },
  },
  "policies.preview": {
    200: {
      examples: {
        publishable: {
          summary: "Replaces version 1 from 1 Jan 2027; nothing blocks a publish",
          value: {
            scopeLabel: "Whole company",
            effectiveFrom: "2027-01-01",
            basis: "version",
            replaces: { version: 1, effectiveFrom: "2026-04-01", closesOn: "2026-12-31" },
            changes: [{ field: "allowManualCodes", from: false, to: true }],
            retroactive: false,
            retroactiveDays: 0,
            issues: [],
            canPublish: true,
            attendancePeriod: null,
          },
        },
        lockedPeriod: {
          summary: "Back-dated into a closed payroll period: reported in `issues`, not as an error",
          value: {
            scopeLabel: "Whole company",
            effectiveFrom: "2026-11-15",
            basis: "version",
            replaces: { version: 1, effectiveFrom: "2026-04-01", closesOn: "2026-11-14" },
            changes: [{ field: "allowManualCodes", from: false, to: true }],
            retroactive: true,
            retroactiveDays: 17,
            issues: [
              "The payroll period 1 Nov 2026 to 30 Nov 2026 is closed. A policy change cannot take effect on or before 30 Nov 2026; choose a later date or reopen the period first.",
            ],
            canPublish: false,
            attendancePeriod: null,
          },
        },
      },
    },
  },
  "policies.endImpact": {
    200: {
      example: {
        endsOn: "2026-12-31",
        scopeLabel: "Company-wide",
        affectedEmployees: 12,
        webAttendanceEmployees: 4,
        uncoveredFrom: "2027-01-01",
        uncoveredTo: null,
        warnings: [
          "About 12 employees may have no attendance policy from 1 January 2027. They will see \"Attendance is not configured yet. Please contact HR.\" (estimate based on current assignments)",
        ],
        issues: [],
      },
    },
  },
  "policies.createDraft": {
    201: { example: { item: COMPANY_V2_DRAFT } },
    409: { examples: { draftExists: { summary: "A draft already waits for this scope", value: apiError("CONFLICT", "A draft for this scope is already waiting. Edit or discard it before starting another.") } } },
  },
  "policies.updateDraft": {
    200: { example: { item: { ...COMPANY_V2_DRAFT, changeReason: "Allow typed codes for rehires and transfers from the Singapore entity" } } },
    409: { examples: { published: { summary: "A published version is never edited", value: apiError("CONFLICT", "Version 1 is published and can't be changed. Publish a new version instead.") } } },
  },
  "policies.publish": {
    200: { example: { item: COMPANY_V2_PUBLISHED } },
  },
  "policies.deactivate": {
    200: { example: { item: COMPANY_V1_DEACTIVATED } },
  },
  "policies.cancelVersion": {
    200: { example: { item: { ...COMPANY_V2_PUBLISHED, status: "cancelled", inForce: false, effectiveTo: null, approvedBy: null } } },
  },
  "policies.replaceVersion": {
    200: { example: { item: { ...COMPANY_V2_PUBLISHED, effectiveFrom: "2027-02-01", changeReason: "Start the new ID format a month later, after payroll cut-over" } } },
  },
};

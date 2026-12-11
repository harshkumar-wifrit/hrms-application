// The 13 default roles of PRD §7, the ONLY place a default grant is written (spec 25, decision PRD-3).
//
// Every tenant gets its own copy of each template as a `RoleDefinition` + `RoleGrant` rows (on creation,
// and by the `role_model` migration for tenants that already existed). After that the tenant's rows are
// the truth and may be edited (spec 26); this file only says what a fresh tenant starts with.
//
// PRD letter → permission key. A cell of the PRD §7 matrix maps to keys by letter:
//   V → :read      view
//   C → :create    create   } until a resource needs them apart, C and E both land on :write — the
//   E → :write     edit     } existing keys (employee:write, …) are kept, not split
//   D → :deactivate
//   A → :approve   (leave:approve, approval:act)
//   X → :export
//   G → :configure (org:manage, leave:policy, settings:manage, approval:configure, role:manage, …)
// The PRD table itself is encoded in `test-support/fixtures/prd-role-matrix.fixture.ts` for spec 42 to assert against.
//
// A template may hold few grants until its module exists (payroll_admin, recruiter, it_asset_manager).
// That is expected: adding a key for a module that does not exist is how templates drift from reality.
// Where the PRD says "limited fields" (payroll_admin's profile, IT's name/ID/department only) the field
// limit is spec 27's job; until it lands a role that would otherwise see the whole directory record gets
// no `employee:read` — only it_asset_manager is in that position today.
//
// Field groups (spec 27: salary, bank, statutory_id, medical, disciplinary) read the PRD's "g" (grantable
// on request) differently from every other cell: "g" means NO default template grant at all — super_admin,
// organization_admin and hr_admin reach salary and bank only through an ad-hoc `FieldGrant` (its own table,
// with a required reason), never through their template. payroll_admin is the PRD's one real default holder
// of those two. The matrix names no holder for identity numbers or medical data; spec 34 gives them to
// hr_admin (statutory_id + medical, read and write), the role that enters them at onboarding.
// auditor's "masked unless granted" is the `masked` scope, not a plain grant.
//
// `employee:read-personal` (spec 34) is the full profile — date of birth, addresses, education, emergency
// contacts. The PRD's "limited" profiles (manager, team_lead, department_head, payroll_admin) do not hold it.
// At `masked` (the Auditor, spec 42 D3a) the profile shows that its values exist, redacted, and no education or
// emergency contacts at all; the read path is `modules/core-hr/employee-personal-mask.ts`.
import { Role } from "@hrms/shared";
import type { Permission, Scope } from "./rbac.js";

export const ROLE_TEMPLATE_CODES = [
  "super_admin", // tenant-side — not the vendor's `platform_admin`
  "organization_admin",
  "hr_admin",
  "hr_executive",
  "payroll_admin",
  "finance_executive",
  "department_head",
  "manager",
  "team_lead",
  "recruiter",
  "it_asset_manager",
  "employee",
  "auditor",
] as const;

export type RoleTemplateCode = (typeof ROLE_TEMPLATE_CODES)[number];

export type TemplateGrant = { permission: Permission; scope: Scope };
export type RoleTemplate = { code: RoleTemplateCode; name: string; grants: readonly TemplateGrant[] };

type GrantMap = Partial<Record<Permission, Scope>>;

const grants = (map: GrantMap): TemplateGrant[] =>
  (Object.entries(map) as [Permission, Scope][]).map(([permission, scope]) => ({ permission, scope }));

// Every employee clocks in and applies for leave for themselves, whatever else their role gives them.
const SELF_SERVICE: GrantMap = { "attendance:check-in": "self", "attendance:regularize": "self", "leave:apply": "self", "leave:read": "self", "resignation:submit": "self" };

export const ROLE_TEMPLATES: readonly RoleTemplate[] = [
  {
    code: "super_admin",
    name: "Super Admin",
    // The old `tenant_admin`, plus every key added in spec 25. "G (All, roles included)".
    grants: grants({
      "employee:read": "all",
      "employee:read-personal": "all",
      "employee:write": "all",
      "employee:import": "all",
      "employee:export": "all",
      "org:manage": "all",
      "attendance:read": "all",
      "attendance:correct": "all",
      ...SELF_SERVICE,
      "leave:approve": "all",
      "leave:read": "all",
      "leave:policy": "all",
      "device:map-users": "all",
      "report:view": "all",
      "report:export": "all",
      "settings:manage": "all",
      "role:manage": "all",
      "role:assign": "all",
      "audit:read": "all",
      "audit:export": "all",
      "document:view": "all",
      "document:upload": "all",
      "document:manage": "all",
      "approval:act": "all",
      "approval:configure": "all",
      "resignation:manage": "all",
      "policy:configure": "all",
      // Spec 46: onboarding templates and the joining-form window. Not `onboarding:manage` (the spec gives that to HR).
      "onboarding:configure": "all",
      // Spec 48: holiday calendars ("G (HR policies)").
      "holiday:manage": "all",
      // Spec 49: shift master and rotation patterns ("G", HR policies). Roster assignment is not a Super Admin default.
      "shift:manage": "all",
    }),
  },
  {
    code: "organization_admin",
    name: "Organization Admin",
    // "G (org setup, role assignment)". `role:assign` lets them give and take roles but not edit what a role
    // grants (`role:manage`, Super Admin's). No `settings:manage` either: the Settings screens stay Super Admin's.
    grants: grants({
      "employee:read": "all",
      "employee:read-personal": "all",
      "employee:write": "all",
      "employee:import": "all",
      "employee:export": "all",
      "org:manage": "all",
      "attendance:read": "all",
      "attendance:correct": "all",
      ...SELF_SERVICE,
      "leave:read": "all",
      "leave:adjust": "all",
      "report:view": "all",
      "report:export": "all",
      "audit:read": "all",
      "audit:export": "all",
      "role:assign": "all",
      "document:view": "all",
      "document:upload": "all",
      "approval:configure": "all",
      "resignation:manage": "all",
      // Spec 49: assign shifts and roster changes across the company.
      "roster:assign": "all",
      // Spec 46: verify joining forms, confirm or cancel joinings. No field permission comes with it.
      "onboarding:manage": "all",
    }),
  },
  {
    code: "hr_admin",
    name: "HR Admin",
    // The old `hr`, plus the keys an HR Admin needs in Phase 1. "G (HR policies)" is `leave:policy`.
    // Identity numbers and dependents (spec 34) are entered by HR at onboarding; bank stays Payroll Admin's.
    grants: grants({
      "employee:read": "all",
      "employee:read-personal": "all",
      "employee:write": "all",
      "employee:import": "all",
      "employee:export": "all",
      "org:manage": "all",
      "attendance:read": "all",
      "attendance:read-location": "all",
      "attendance:approve": "all",
      "attendance:lock": "all",
      "attendance:correct": "all",
      ...SELF_SERVICE,
      "leave:approve": "all",
      "leave:read": "all",
      "leave:adjust": "all",
      "leave:policy": "all",
      "device:map-users": "all",
      "report:view": "all",
      "report:export": "all",
      "document:view": "all",
      "document:upload": "all",
      "document:manage": "all",
      "approval:act": "all",
      // Spec 39 / PRD §6.2: the HR admin defines approval chains (e.g. "finance above a threshold") without a code release.
      "approval:configure": "all",
      "resignation:manage": "all",
      "policy:configure": "all",
      "field:statutory_id:read": "all",
      "field:statutory_id:write": "all",
      "field:medical:read": "all",
      "field:medical:write": "all",
      // Spec 46: onboarding templates and the joining-form window; joining verification, confirmation and cancellation.
      "onboarding:configure": "all",
      "onboarding:manage": "all",
      // Spec 48: holiday calendars ("G (HR policies)").
      "holiday:manage": "all",
      // Spec 49: shift master and rotation patterns, and roster assignment across the company.
      "shift:manage": "all",
      "roster:assign": "all",
    }),
  },
  {
    code: "hr_executive",
    name: "HR Executive",
    // "(Dept or Loc)": every grant here is a targeted scope. The assignment carries the target — a department,
    // a branch or a legal entity — and it is required (validated on assignment). Written as `department`.
    grants: grants({
      "employee:read": "department",
      "employee:read-personal": "department",
      "employee:write": "department",
      "attendance:read": "department",
      "attendance:read-location": "department",
      "attendance:correct": "department",
      ...SELF_SERVICE,
      "leave:read": "department",
      "leave:adjust": "department",
      "report:view": "department",
      "document:view": "department",
      "document:upload": "department",
      // Spec 46: joinings of the assigned department (verify, confirm, cancel).
      "onboarding:manage": "department",
      "resignation:manage": "department",
      // Spec 49: assign shifts for the employees of their own department only.
      "roster:assign": "department",
    }),
  },
  {
    code: "payroll_admin",
    name: "Payroll Admin",
    // "C E (prepare)" on the payroll run: `payroll:prepare`, a reserved key until the payroll module exists.
    // It is the other half of the segregation-of-duties pair with `payroll:approve` (`lib/access/sod.ts`), which
    // no template holds. "V (limited fields, All)" on the profile. "V E (All)" on salary and bank (spec 27)
    // is this template's real default field grant — the PRD's only non-"g" holder of those two groups.
    grants: grants({
      "payroll:prepare": "all",
      "employee:read": "all",
      "attendance:read-locked": "all",
      ...SELF_SERVICE,
      "report:view": "all",
      "report:export": "all",
      "field:salary:read": "all",
      "field:salary:write": "all",
      "field:bank:read": "all",
      "field:bank:write": "all",
    }),
  },
  {
    code: "finance_executive",
    name: "Finance Executive",
    // Expenses and loans (V A X) arrive with their module; no profile access ("-").
    grants: grants({
      ...SELF_SERVICE,
      "report:view": "all",
      "report:export": "all",
      "approval:act": "all",
    }),
  },
  {
    code: "department_head",
    name: "Department Head",
    // Scoped to a department chosen at assignment (required). "V A (Dept)".
    grants: grants({
      "employee:read": "department",
      "attendance:read": "department",
      "attendance:approve": "department",
      ...SELF_SERVICE,
      "leave:approve": "department",
      "leave:read": "department",
      "report:view": "department",
      "approval:act": "department",
    }),
  },
  {
    code: "manager",
    name: "Manager",
    // The old `manager`, plus approvals for the reporting chain. "(T)" = `team`, the live hierarchy.
    grants: grants({
      "employee:read": "team",
      "attendance:read": "team",
      "attendance:approve": "team",
      ...SELF_SERVICE,
      "leave:approve": "team",
      "leave:read": "team",
      "report:view": "team",
      "report:export": "team",
      "approval:act": "team",
    }),
  },
  {
    code: "team_lead",
    name: "Team Lead",
    // "A if delegated" — delegation is spec 38, so no approval grant here.
    grants: grants({
      "employee:read": "team",
      "attendance:read": "team",
      ...SELF_SERVICE,
      "leave:read": "team",
      "report:view": "team",
    }),
  },
  {
    code: "recruiter",
    name: "Recruiter",
    // Recruitment keys arrive with the recruitment module; the PRD gives no profile access.
    grants: grants({ ...SELF_SERVICE }),
  },
  {
    code: "it_asset_manager",
    name: "IT or Asset Manager",
    // Asset keys arrive with the assets module. "V (name, ID, department only)" needs spec 27's field limit
    // before it can be a grant, so there is no `employee:read` yet.
    grants: grants({ ...SELF_SERVICE }),
  },
  {
    code: "employee",
    name: "Employee",
    // The old `employee`. `employee:read` at `self` is "your own record" (ESS) — it does not open the
    // employee directory, which needs a scope wider than `self`.
    grants: grants({
      "employee:read": "self",
      "employee:read-personal": "self",
      "attendance:read": "self",
      ...SELF_SERVICE,
      "document:view": "self",
      "document:upload": "self",
    }),
  },
  {
    code: "auditor",
    name: "Auditor or Read-Only",
    // "V (masked unless granted)" (spec 27): sees that every protected field exists, but masked, on any
    // record `employee:read` already reaches — a `FieldGrant` is what lifts one group to full for them.
    // The personal profile is masked too (spec 42 D3a, least privilege): `masked`, not `all`, so the Auditor sees
    // that a date of birth or address exists, never its value. Existing tenants are migrated by
    // 20261203110000_auditor_personal_masked, because templates seed only when a tenant is created.
    // Reads and exports everything else, changes nothing.
    grants: grants({
      "employee:read": "all",
      "employee:read-personal": "masked",
      "attendance:read": "all",
      "leave:read": "all",
      "report:view": "all",
      "report:export": "all",
      "audit:read": "all",
      "audit:export": "all",
      "field:salary:read": "masked",
      "field:bank:read": "masked",
      "field:statutory_id:read": "masked",
      "field:medical:read": "masked",
      "field:disciplinary:read": "masked",
    }),
  },
];

export const getRoleTemplate = (code: RoleTemplateCode): RoleTemplate => {
  const template = ROLE_TEMPLATES.find((candidate) => candidate.code === code);
  if (!template) throw new Error(`Unknown role template: ${code}`);
  return template;
};

/**
 * `User.role` is the primary role: it lands the user, labels them and rides in the token, and carries no
 * authority. Existing logins keep their enum value; this says which template each one holds as its
 * `UserRole`. (Mapping `tenant_admin` → tenant-side Super Admin is awaiting sign-off from the PRD author.)
 */
export const PRIMARY_ROLE_TEMPLATE = {
  [Role.TenantAdmin]: "super_admin",
  [Role.Hr]: "hr_admin",
  [Role.Manager]: "manager",
  [Role.Employee]: "employee",
} as const satisfies Record<string, RoleTemplateCode>;

export type PrimaryRole = keyof typeof PRIMARY_ROLE_TEMPLATE;

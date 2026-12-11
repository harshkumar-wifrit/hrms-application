// Spec 42 gate fixture, derived from PRD §7 and the Phase 1 permissions that exist today.
// A missing role in a permission row means the PRD gives no default grant for that action.
// PRD `g` is grantable on request, never a default field grant.
import type { Permission, Scope } from "../../lib/access/rbac.js";
import type { RoleTemplateCode } from "../../lib/access/role-templates.js";

type ExpectedScopes = Partial<Record<RoleTemplateCode, Scope>>;

export const PRD_PHASE1_GRANTS: Partial<Record<Permission, ExpectedScopes>> = {
  "employee:read": { super_admin: "all", organization_admin: "all", hr_admin: "all", hr_executive: "department", payroll_admin: "all", department_head: "department", manager: "team", team_lead: "team", employee: "self", auditor: "all" },
  "employee:write": { super_admin: "all", organization_admin: "all", hr_admin: "all", hr_executive: "department" },
  "employee:import": { super_admin: "all", organization_admin: "all", hr_admin: "all" },
  "employee:export": { super_admin: "all", organization_admin: "all", hr_admin: "all" },
  "attendance:read": { super_admin: "all", organization_admin: "all", hr_admin: "all", hr_executive: "department", department_head: "department", manager: "team", team_lead: "team", employee: "self", auditor: "all" },
  "leave:approve": { super_admin: "all", hr_admin: "all", department_head: "department", manager: "team" },
  "report:view": { super_admin: "all", organization_admin: "all", hr_admin: "all", hr_executive: "department", payroll_admin: "all", finance_executive: "all", department_head: "department", manager: "team", team_lead: "team", auditor: "all" },
  "report:export": { super_admin: "all", organization_admin: "all", hr_admin: "all", payroll_admin: "all", finance_executive: "all", manager: "team", auditor: "all" },
  "role:manage": { super_admin: "all" },
  "role:assign": { super_admin: "all", organization_admin: "all" },
  "audit:read": { super_admin: "all", organization_admin: "all", auditor: "all" },
  "audit:export": { super_admin: "all", organization_admin: "all", auditor: "all" },
  "approval:configure": { super_admin: "all", organization_admin: "all", hr_admin: "all" },
  "field:salary:read": { payroll_admin: "all", auditor: "masked" },
  "field:bank:read": { payroll_admin: "all", auditor: "masked" },
  "field:statutory_id:read": { hr_admin: "all", auditor: "masked" },
  "field:medical:read": { hr_admin: "all", auditor: "masked" },
  "document:view": { super_admin: "all", organization_admin: "all", hr_admin: "all", hr_executive: "department", employee: "self" },
};

// Named Phase 1 interpretations of broad PRD cells. Deferred module keys are not claimed here.
export const PRD_PHASE1_EXCEPTIONS = {
  limitedProfile: "The PRD's limited IT profile view has no safe field subset yet, so it has no employee:read grant.",
  selfServiceEdit: "The employee's PRD profile edit is through a Spec 40 approval, not employee:write.",
  sensitiveGrantable: "PRD `g` creates no default salary or bank access for tenant administrators.",
  hrIdentity: "Spec 34 gives HR Admin default statutory and medical field access for onboarding.",
  deferredReports: "Recruitment, asset and employee self reports await their modules and have no Phase 1 report:view grant.",
} as const;

/**
 * Permissions PRD §7 has no direct cell for (its columns are business areas, not these keys). They were reviewed at
 * the Spec 42 gate and pinned to what the templates ship, so any change to them also fails the gate and has to be
 * re-reviewed here. Owner sign-off pending (context/spec-42-progress.md). Reasons:
 * - employee:read-personal follows the PRD "profile" column's view rows; HR Executive is department, employee self.
 * - org:manage / leave:policy / policy:configure / settings:manage / document:manage map to the PRD "configuration" G cells.
 * - attendance:check-in and leave:apply are self-service for every employee-backed role (PRD ESS); auditor and none other.
 * - attendance:correct follows the "attendance & leave" E cells.
 * - device:map-users is the biometric mapping step (paused spec 16 area), kept to the configuring roles.
 * - document:upload follows the "profile" C/E cells plus ESS self upload.
 * - approval:act follows the A cells; the engine still checks the step's assignee (spec 37), so this is reach, not authority.
 * - field:*:write follow the PRD `g`-free sensitive owners: payroll for salary/bank, HR Admin for statutory/medical.
 * - field:disciplinary:*, payroll:approve, bank_change:* have no default holder: PRD §13 segregation of duties and the
 *   payroll module (Phase 2) decide them; auditor sees disciplinary masked.
 */
export const PRD_PHASE1_PINNED: Partial<Record<Permission, ExpectedScopes>> = {
  "resignation:submit": { super_admin: "self", organization_admin: "self", hr_admin: "self", hr_executive: "self", payroll_admin: "self", finance_executive: "self", department_head: "self", manager: "self", team_lead: "self", recruiter: "self", it_asset_manager: "self", employee: "self" },
  "resignation:manage": { organization_admin: "all", hr_admin: "all", super_admin: "all", hr_executive: "department" },
  // Spec 52-56 keys (pinned interpretations from the spec text; roles as shipped in role-templates.ts).
  // Payroll Admin's attendance view is locked-only (spec 56 section 18): the old attendance:read row no longer applies.
  "attendance:read-locked": { payroll_admin: "all" },
  "attendance:read-location": { hr_admin: "all", hr_executive: "department" },
  "attendance:approve": { hr_admin: "all", department_head: "department", manager: "team" },
  "attendance:lock": { hr_admin: "all" },
  "attendance:regularize": { super_admin: "self", organization_admin: "self", hr_admin: "self", hr_executive: "self", payroll_admin: "self", finance_executive: "self", department_head: "self", manager: "self", team_lead: "self", recruiter: "self", it_asset_manager: "self", employee: "self" },
  "employee:read-personal": { super_admin: "all", organization_admin: "all", hr_admin: "all", hr_executive: "department", employee: "self", auditor: "masked" },
  "org:manage": { super_admin: "all", organization_admin: "all", hr_admin: "all" },
  "attendance:correct": { super_admin: "all", organization_admin: "all", hr_admin: "all", hr_executive: "department" },
  "attendance:check-in": { super_admin: "self", organization_admin: "self", hr_admin: "self", hr_executive: "self", payroll_admin: "self", finance_executive: "self", department_head: "self", manager: "self", team_lead: "self", recruiter: "self", it_asset_manager: "self", employee: "self" },
  "leave:apply": { super_admin: "self", organization_admin: "self", hr_admin: "self", hr_executive: "self", payroll_admin: "self", finance_executive: "self", department_head: "self", manager: "self", team_lead: "self", recruiter: "self", it_asset_manager: "self", employee: "self" },
  "leave:read": { super_admin: "all", organization_admin: "all", hr_admin: "all", hr_executive: "department", payroll_admin: "self", finance_executive: "self", department_head: "department", manager: "team", team_lead: "team", recruiter: "self", it_asset_manager: "self", employee: "self", auditor: "all" },
  "leave:adjust": { organization_admin: "all", hr_admin: "all", hr_executive: "department" },
  "leave:policy": { super_admin: "all", hr_admin: "all" },
  "device:map-users": { super_admin: "all", hr_admin: "all" },
  "settings:manage": { super_admin: "all" },
  "document:upload": { super_admin: "all", organization_admin: "all", hr_admin: "all", hr_executive: "department", employee: "self" },
  "document:manage": { super_admin: "all", hr_admin: "all" },
  "approval:act": { super_admin: "all", hr_admin: "all", finance_executive: "all", department_head: "department", manager: "team" },
  "policy:configure": { super_admin: "all", hr_admin: "all" },
  // Spec 46 §Permissions (not a PRD §7 cell): configure for Super Admin and HR Admin; manage for HR Admin and
  // Organization Admin (all) and HR Executive (department). Owner sign-off pending with the rest of this map.
  "onboarding:configure": { super_admin: "all", hr_admin: "all" },
  "onboarding:manage": { organization_admin: "all", hr_admin: "all", hr_executive: "department" },
  // Spec 48 / PRD §7 "G (HR policies)": holiday calendars for Super Admin and HR Admin only.
  "holiday:manage": { super_admin: "all", hr_admin: "all" },
  // Spec 49 §20 (not a PRD §7 cell): shift master for Super Admin and HR Admin; roster assignment for HR Admin and
  // Organization Admin (all) and HR Executive (department). Managers read the roster through `attendance:read`.
  "shift:manage": { super_admin: "all", hr_admin: "all" },
  "roster:assign": { organization_admin: "all", hr_admin: "all", hr_executive: "department" },
  "field:salary:write": { payroll_admin: "all" },
  "field:bank:write": { payroll_admin: "all" },
  "field:statutory_id:write": { hr_admin: "all" },
  "field:medical:write": { hr_admin: "all" },
  "field:disciplinary:read": { auditor: "masked" },
  "field:disciplinary:write": {},
  "payroll:prepare": { payroll_admin: "all" },
  "payroll:approve": {},
  "bank_change:create": {},
  "bank_change:approve": {},
};

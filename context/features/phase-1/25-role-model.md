# Role Model — 13 Templates, Scopes, Multi-Role Users

## Overview

Decision PRD-3: all 13 role templates from PRD §7 ship in Phase 1. The five hardcoded roles in `rbac.ts` become data: per-tenant role definitions with grants, assigned to users with a scope target, and a user's access is the union of their roles. This is the largest structural change in Phase 1; the admin screens come in spec 26.

**Implements:** PLT-004, MGR-003, §7 rules 3 (live reporting hierarchy), 8 (multi-role union), "nobody can raise their own permissions", "a role change takes effect on the next request".
**Depends on:** 24

## Requirements

### The 13 templates (PRD §7)

`super_admin` *(tenant-side — not the platform role)*, `organization_admin`, `hr_admin`, `hr_executive`, `payroll_admin`, `finance_executive`, `department_head`, `manager`, `team_lead`, `recruiter`, `it_asset_manager`, `employee`, `auditor`.
Defaults live in one file, `apps/api/src/lib/role-templates.ts`, as `{ code, name, grants: [{ permission, scope }] }`. It is the only place a default is written, and the PRD §7 table is encoded next to it as a test fixture (spec 42 asserts they match).

### Grants

- Permission keys stay `resource:action`. This spec **keeps every existing key** (`employee:read`, `attendance:correct`, …) and adds only keys Phase 1 features need: `role:manage`, `audit:read`, `audit:export`, `document:view|upload|manage`, `approval:act`, `approval:configure`, `employee:export`, `field:*` (spec 27). Later modules add their keys to the templates in their own specs (payroll to `payroll_admin`, etc.), so a template may hold few grants until its module exists. That is expected.
- Scopes widen to: `all | entity | branch | department | team | self | none` (`team` = reporting chain; `entity`/`branch`/`department` are the PRD's (Loc)/(Dept) scopes).
- A cell in the PRD matrix maps to keys by letter: V→`:read`, C→`:create`, E→`:write`, D→`:deactivate`, A→`:approve`, X→`:export`, G→`:configure`. The mapping table is part of `role-templates.ts` and documented in a comment.

### Schema (migration `role_model`)

- `RoleDefinition { id, tenantId, code, name, isSystem, basedOn?, status active|inactive }` unique `(tenantId, code)`.
- `RoleGrant { roleId, permission, scope }` unique `(roleId, permission)`.
- `UserRole { id, tenantId, userId, roleId, scopeEntityId?, scopeBranchId?, scopeDepartmentId?, grantedBy, grantedAt }` — a role needing a scope target (HR Executive "Dept or Loc", Department Head) must carry one; validated on assignment.
- RLS + scoping extension on all three (spec 23).
- **Seeding:** the 13 templates are copied into every tenant on creation and by this migration for existing tenants.
- **Existing users:** `tenant_admin` → `super_admin` (tenant-side), `hr` → `hr_admin`, `manager` → `manager`, `employee` → `employee`. `User.role` (the enum) stays as the **primary role code** — used for the token, landing page and display only. *Confirm this mapping with the PRD author* (see Notes).

### Resolution

- `resolveAccess(userId)` loads the user's `UserRole` rows + grants once per request and returns the union: for each permission the widest scope, plus the scope targets. `can(access, permission)` replaces `can(role, permission)`; callers that only need a boolean keep working through a thin wrapper.
- `withTenant` calls it after its existing user-row re-read (spec 14), so **a role change applies on the next request**.
- `resolveTeamEmployeeIds()` is generalised to `resolveVisibleEmployeeIds(access, permission)` covering all scopes. `team` follows the **live** hierarchy (`Employee.managerId` now; spec 35's effective-dated lines later) with **no cached lists**.
- Employee-list and detail routes use it instead of the hardcoded `scope === "self"` refusal from spec 12 (the `employee` role stays refused there through its grants, not a special case).
- **JWT:** the payload stays exactly `{ userId, tenantId, role }`, where `role` is the primary role code and **carries no authority** — authority is always read from the database. The guardrail text is reworded accordingly in `coding-standards.md` and `project-overview.md`.
- Nobody can raise their own permissions: assignment and grant changes to oneself are refused (409), as in spec 14.

### Platform

- `platform_admin` stays outside this model (no tenant, never reaches `can()`).

## Notes

- **Decisions — (1) approved Oct 17, 2026; (2) still open, to be settled later:** (1) tenant_admin → tenant-side Super Admin (vs Organization Admin); (2) a PRD "Super Admin" has `G (All, roles included)` while Organization Admin has `G (org setup, role assignment)` — does Organization Admin keep role-template editing? Spec 26 assumes the PRD text: Super Admin edits templates, both assign roles.
- The Settings → Roles tab from spec 14 keeps working off the new data until spec 26 replaces it.
- Do not add keys for modules that do not exist yet; that is how templates drift from reality.

## Testing

1. Migration: every existing user ends with exactly one `UserRole` matching the mapping; behaviour on every existing screen is unchanged for the four old roles (run the spec-22 permission matrix before and after)
2. A user with `hr_executive` scoped to Department X sees only that department's employees; another department's id → 404
3. A user holding `manager` + `department_head` gets the union; revoke one and the next request reflects it (no re-login)
4. `team` scope follows a manager change immediately (move an employee, next request differs)
5. Assigning yourself a role / editing a grant on a role you hold → 409
6. A role needing a scope target without one → 400
7. Another tenant's role or role id → 404; body `tenantId` ignored
8. The `employee` role is still refused on the employees directory and still reads own data
9. Tokens issued before the migration (primary role in payload) keep working
10. `npm run test`, `test:integration`, `lint`, `build` pass

# Role Administration — Templates, Assignment, Segregation of Duties

## Overview

The screens and rules that let a tenant administer the role model from spec 25: clone and edit templates, remove roles they do not need, assign roles (with scope targets) to users, and be stopped from creating conflicting access. Includes the PRD's permission-change audit and the periodic access review.

**Implements:** PLT-004 (role templates and customization), §7 rules 2 (segregation of duties), 5 (clone/edit, conflicts refused), 6 (permission-change audit + notification), 7 (access review), 8 (multi-role evaluation).
**Depends on:** 25

## Requirements

### Roles tab (`/settings` → Roles & permissions)

- Lists the tenant's roles: name, template/custom badge, active/inactive, user count. Replaces the read-only matrix from spec 14.
- **Clone** a role → editable copy. **Edit** grants in a grid (permission × scope) with a diff summary before saving. System templates can be edited by `super_admin` (tenant-side) only; `organization_admin` may assign but not edit (see spec 25 Notes).
- **Remove = deactivate** (PRD: deactivate, never delete). The PRD does not say what happens to users still holding the role, so this spec decides: **blocked with a 409 listing the user count** until they are reassigned. Confirm with Aditya.
- Permission: new `role:manage` (`super_admin` all; `organization_admin` assignment only via a separate `role:assign`).

### Assigning roles (Users tab, spec 14)

- A user row shows role chips; "Manage roles" dialog adds/removes roles and sets the scope target (entity / branch / department picker) when the role needs one.
- The old single "Change role" action is replaced. Self-assignment refused (spec 25).

### Segregation of duties (PRD §7 rule 2, 5)

- `SOD_CONFLICTS` in code: pairs of permissions that must not meet in one user's **effective** access. Phase 1 ships the pairs whose permissions exist or are reserved: `payroll:prepare` × `payroll:approve` and `bank_change:create` × `bank_change:approve` (PRD §7 rule 2; the keys are reserved now and gain routes with their modules). More pairs arrive with their modules. "Nobody approves their own request" is a per-request rule enforced by the approval engine (spec 37), not a role-save rule.
- Evaluated at **save time** on role-grant edits and on role assignment, across all of the user's roles (rule 8). A conflict is refused with the pair named: "This would let one person both prepare and approve payroll (payroll:prepare + payroll:approve)".

### Audit and notification (rule 6)

- Every grant, revoke, template edit, role assignment and deactivation writes `role.*` / `user_role.*` audit rows with who, when, old/new state and a **required reason**, in the same transaction.
- The affected user (and the acting admin) get the in-app notification NT-06 once spec 30 exists; until then the audit row is the record. Leave a clearly marked hook (`notifyRoleChange`) that spec 30 fills.

### Access review (rule 7)

- `/settings/access-review` lists users holding sensitive permissions (`field:*`, `role:manage`, `audit:*`, `*:export`, later payroll) with role, scope, granted by/when and **Confirm / Revoke** (revoke needs a reason, audited). Manual page now; the quarterly reminder is scheduled by spec 29's job runner once it exists (note, do not build here).

## Notes

- Role changes take effect on the next request (spec 25); revoking the last `super_admin` of a tenant is refused (409). The vendor-assisted recovery in PRD PLT is a platform procedure, documented not built.
- Keep the grid readable on mobile: stacked per-permission cards under `md` (the spec-14 lesson).

## Testing

1. Clone `hr_admin`, remove one grant, assign it → that user lacks it on the next request
2. Assign `payroll_admin` + a role holding `payroll:approve` (test fixture) → refused naming the pair; same via editing a grant
3. Multi-role case: each role alone is fine, the union conflicts → refused
4. Deactivate a role with 2 users → 409 with the count; reassign, retry → 200
5. Remove the last `super_admin` → 409
6. Every change writes one audit row with reason; failure rolls both back
7. `organization_admin` can assign but gets 403 on editing a template; `manager`/`employee` 403 on every route
8. Access review shows exactly the users holding sensitive grants; Revoke removes access and is audited
9. Tenant B's roles/users → 404
10. Light/dark, 390px, all five states; `npm run test`, `test:integration`, `lint`, `build` pass

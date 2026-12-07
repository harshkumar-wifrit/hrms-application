# Fix 10 — Protected administrator accounts (P0 security, authorization audit)

## Overview

HR Admin could change the employee record, shifts and roster, and see actions on the Users list, for Super Admin and Organization Admin accounts. Role, permission, disable and MFA-reset routes were already guarded by `role:manage` / `role:assign` / `settings:manage`, so HR Admin was refused there. The write paths that check only reach and scope were not.

This fix applies one rule everywhere a protected administrator can be changed: the actor needs the authority that could take the administrative role away. No new permission, no migration, no new route.

**Implements / restores:** PLT-004 (role-based access control), decision D-78-4 (protected administrators), PRD §7 rule 2 (segregation of duties).
**Depends on:** 25, 26 (role administration and `lockRoleAdministration`), 78 (individual overrides, `loadAccess`), Fix 09 (`resolveRoleAdminAuthority` under the lock).
**Decisions:** PROT-1 to PROT-8 in `context/decisions-made.md`. PROT-6 and PROT-7 are OPEN for the PRD author.

## Vulnerability (before)

| Surface | Guard before | Abuse |
|---|---|---|
| Employee record writes (`PATCH` employee, section writes, `canEdit`) | reach/scope and `employee:write` | HR Admin edits a Super Admin's record (name, contact, bank-adjacent fields the section allows). |
| Employment history and dotted lines | reach/scope | Records employment events against an administrator. |
| Shift assignment, bulk assignment, CSV, roster read (`canAssign`) | `roster:assign` / `shift:manage` and reach | HR Admin moves a Super Admin's roster. |
| Settings → Users row actions (`canDisable`, menu) | `settings:manage` shown client-side only | Controls visible to a viewer the server would refuse. |
| Sessions sign-out, MFA reset | `settings:manage` | Signs out or resets the two-factor sign-in of an administrator. |
| Role assignment and revoke on an administrator | role-level check only | Gives or takes a role from someone whose own roles need `role:manage`. |

## Correction

### Shared rule (reused, not new)

- `lib/access/role-guards.ts`: `administratorRefusal(authority, heldGrants, action)` — the rule Fix 09 and spec 26 already use. It returns a refusal message or null. `ADMINISTRATIVE_PERMISSIONS` = `role:assign`, `role:manage`, `settings:manage`.
- `lib/access/target-protection.ts` (new): the one guard module.
  - `assertMayChangeEmployeeAccount` / `assertMayChangeUserAccount`: write checks. A protected target is re-read under `lockRoleAdministration`, then judged against the actor's live authority (`resolveRoleAdminAuthority`). An ordinary target costs one read and no lock.
  - `assertMayAdministerUserRoles`: role assign and revoke, using the authority already read inside the caller's lock.
  - `mayChangeEmployeeAccount`, `protectedUsersBeyondAuthority`, `protectedEmployeesBeyondAuthority`: display and bulk/roster exclusion. Writes check again.

### Per surface

| Surface | After |
|---|---|
| Employee record (`employee-record-service.ts`, `employee-service.ts`) | `assertSectionWritable` and `updateEmployee` call the guard after the permission check. `editCapabilities` returns all false when the viewer may not change the record. |
| Employment history (`employment-history-service.ts`) | Guard in `recordEmploymentEventInTransaction`, `addDottedLine`, `endDottedLine`. |
| Shifts and roster (`assignment-service.ts`, `assignment-table.ts`, `roster-read.ts`) | `assertCanAssign` calls the guard. `canAssign` is false for protected people beyond authority. |
| Bulk and CSV (`bulk-assignment.ts`) | Protected people beyond authority are excluded from the candidate set. A CSV row naming one is a row error and blocks confirm. Confirm takes `lockRoleAdministration` first. Also fixed: candidate filters were overwriting each other on the id key; they are now combined with AND. |
| Roles (`role-service.ts`) | `assignRole` and `revokeRole` call `assertMayAdministerUserRoles`. |
| Users list (`user-service.ts`, `routes.ts`) | `listUsers(actorUserId)` returns `canAdminister` per row. Disable, change main role, sessions and MFA reset check on the server. |
| Sessions and MFA reset (`user-service.ts`, `mfa-admin-service.ts`) | `assertMayChangeUserAccount` before the write. |
| Disable (`user-service.ts`) | `assertMayChangeUserAccount` / `assertMayAdministerUserRoles` after the existing `assertMayDisableHolder`. |
| User permissions (`user-permission-service.ts`) | `protectedAdministratorRefusal` delegates to `administratorRefusal`. Effective grants read through `loadAccess`. |

### Frontend

- `apps/web/.../settings/settings-format.ts`: `canDisableUser` now uses the server flag (`canManageUsers && user.canAdminister === true`). It replaces hard-coded role codes. Missing flag fails closed.
- `users-tab.tsx`: every row action and the menu are gated on `canAdminister`. The UI follows the server; it is not the control.

## Gaps not fixed (see decisions PROT-6 to PROT-8)

- PRD conflict: HR Admin's company-wide employee write vs the protected-account rule (PROT-6, OPEN).
- Whether HR may assign shifts to administrators at all (PROT-7, OPEN).
- `createFieldGrant` has no caller today. It needs an authority check before any route uses it (PROT-8).

## Verification

- Unit: `target-protection.test.ts` (new), `role-guards.test.ts` (new `administratorRefusal` block), `user-service.test.ts`, `role-service.test.ts`, `settings-format.test.ts`. Full API unit suite: 115 files, 1735 tests passed.
- Integration: `integration/target-protection.int.test.ts` (new, real Postgres, sections A–H). Full local suite (includes RLS): 57 files, 2232 tests passed, 33 todo, exit 0.
- `npm run lint`, `tsc --noEmit` (api, web), `npm run build`: all pass.
- Browser walkthrough: **not done.**

## Files

Backend: `lib/access/role-guards.ts`, `lib/access/target-protection.ts` (new), `lib/access/target-protection.test.ts` (new), `lib/access/role-guards.test.ts`, `modules/settings/{user-permission-service,role-service,role-service.test,user-service,user-service.test,mfa-admin-service,routes,openapi}.ts`, `modules/core-hr/{employee-record-service,employee-service,employment-history-service}.ts`, `modules/shifts/{assignment-service,bulk-assignment,assignment-table,roster-read}.ts`, `openapi/samples/settings.ts`, `integration/target-protection.int.test.ts` (new).

Frontend: `apps/web/src/app/(dashboard)/settings/{settings-format,settings-format.test,users-tab}.tsx/.ts`, `packages/shared/src/settings.ts` (optional `canAdminister`).

Database: none. No migration.

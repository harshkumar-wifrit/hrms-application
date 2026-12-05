# Fix 09 — Role-change authority on Settings → Users (P0 security)

## Overview

Three Settings → Users writes change what a person may do, but were guarded only by `settings:manage`. They skipped the role-administration rules that `POST /users/:id/roles` and `…/revoke` already enforce (spec 26). A login holding `settings:manage` without `role:manage` could make any account a Super Admin, including a second account of its own, and could disable every Super Admin, including the last one.

This fix gives the three writes the same authority checks as assigning and revoking a role. The checks read live grants inside the role-administration lock. It adds no new permission, no migration and no new route.

**Implements / restores:** PLT-004 (role-based access control), the PLT business rule "Nobody can raise their own permissions", and PRD §7 rules 2 (segregation of duties), 6 (permission-change audit) and 8 (multi-role union).
**Depends on:** 25 (role model), 26 (role administration: `lockRoleAdministration`, `assertNotLastSuperAdmin`, `assertUsersConflictFree`), 26a, 31 (invite flow).
**Approved decisions:** A-D1 (every role-bearing invite needs `role:assign`), A-D2 (disable is hardened, and the last Super Admin is protected) and 09-4 (only `active` logins count as Super Admins, approved 2026-12-05). 09-6 was not accepted as a residual and is corrected here. The existing `settings:manage` route guards stay as they are. No migration.

## Vulnerability

| Route | Before | Abuse |
|---|---|---|
| `PATCH /api/settings/users/:id/role` | `settings:manage` only. `changeUserRole` called `swapPrimaryRole`, which deletes the old template's `UserRole` and creates the new one, with no `role:assign` check and no "only someone with `role:manage` may give or take a role that manages roles" rule. | A custom role with `settings:manage` (or `settings:manage` + `role:assign`, without `role:manage`) could promote anyone to `tenant_admin`, which grants the `super_admin` template with `role:manage`, or demote any Super Admin. |
| `POST /api/settings/users` | `settings:manage` only. `inviteUser` gave the new login its role template (`swapPrimaryRole`) with no authority check. | Indirect self-escalation: invite a mailbox you control as `tenant_admin`, accept, and hold Super Admin. The "can't change your own role" rule never applied, because it is a different account. |
| `POST /api/settings/users/:id/disable` | `settings:manage` only. No role-administration lock, no check on who the target is, and no last-Super-Admin check. | Disable every Super Admin, including the last active one, which locks the company out of role administration. Concurrent disables were not serialised. |

Root cause: the primary-role code path (`user-service.ts`) was written before spec 26 split `role:assign` from `role:manage`. When spec 26 added the authority rule to `role-service.ts` (`grantsRoleManagement` + `RoleContext.canManageRoles`), the rule was not applied to the Users paths that also create and delete `UserRole` rows. Separately, `canManageRoles` was computed from `req.tenant.access`, which is resolved at the start of the request, before the lock. A writer could therefore act on authority that a concurrent, already-committed write had taken away.

## Correction

### Shared checks (centralised once, used by all five role-changing writes)

- `lib/access/access.ts` → **`resolveRoleAdminAuthority(tx, actorUserId)`**: reloads the actor through `loadAccess` (live `UserRole`/`RoleGrant` rows, active roles only) **inside the caller's transaction, after `lockRoleAdministration`**. Returns `{ canAssignRoles, canManageRoles }`. An actor whose login is no longer `active` gets no authority.
- `lib/access/role-guards.ts`:
  - **`assertMayAdministerRole(authority, grants)`**: 403 without `role:assign`. Also 403 without `role:manage` when the role's grants include `role:manage` (scope ≠ `none`). This is the rule `role-service.ts` already had, moved here unchanged together with `grantsRoleManagement` and `MANAGES_ROLES_MESSAGE`.
  - **`assertMayDisableHolder(authority, heldGrants)`**: a person holding no `role:assign`/`role:manage` grant can still be disabled with `settings:manage` alone. Someone who holds `role:assign` needs `role:assign` to be disabled, and someone who holds `role:manage` needs `role:manage`, which is the authority a revoke of those roles would need.
  - **`assertNotLastSuperAdmin`** now counts only other logins whose status is **`active`** (before: "not `disabled`"). An invited login cannot sign in until it accepts, and it may never accept, so it is not a safety net. This tightens revoke and main-role change as well as the new disable check.
- `lib/access/primary-role.ts` → **`primaryRoleGrants(tx, tenantId, role)`**: the tenant's live grants for the template a primary role maps to. Authority is judged from these grants, not from the role's name.

### Per route

| Route | After |
|---|---|
| `PATCH /users/:id/role` | Route guard unchanged (`settings:manage`). In the transaction: lock → live authority → 403 without `role:assign` → 404 → no-op if unchanged → `assertMayAdministerRole` for the **current** and the **proposed** template's live grants → last-Super-Admin (409) → swap → SoD across all held roles (409, rolls back) → audit + NT-06. The 409 for changing your own role is unchanged and comes first. |
| `POST /users` | Route guard unchanged. In the transaction: lock → live authority → `assertMayAdministerRole` for the proposed template's live grants → existing email/employee checks → create → swap → audit → invite email. |
| `POST /users/:id/disable` | Route guard unchanged. In the transaction: lock → 404 → no-op if already disabled → read the target's **active** roles → `assertMayDisableHolder` with live authority → `assertNotLastSuperAdmin` if they hold `super_admin` → disable → revoke every refresh token → audit. The 409 for disabling yourself is unchanged. |
| `POST /users/:id/roles`, `…/revoke` | Same rule as before, but the authority now comes from `resolveRoleAdminAuthority` inside the lock instead of the request-time `canManageRoles`. `RoleContext` no longer carries `canManageRoles`, and `routes.ts` no longer computes it. |
| `POST /roles/:id/clone`, `PATCH /roles/:id/grants`, `PATCH /roles/:id/mfa`, `POST /roles/:id/deactivate`, `…/reactivate`, `POST /access-review/:id/confirm` (decision 09-6) | Route guard unchanged (`role:manage`). Right after `lockRoleAdministration`: `assertMayManageRoles(resolveRoleAdminAuthority(…))`, 403 before any read or write. Access-review confirm takes the lock for this (it did not before). |
| `POST /access-review/:id/revoke` | Unchanged: it calls `revokeRole`, which re-reads authority inside the lock (row above). |

Every refusal is thrown before any write, or rolls the transaction back, so the target user, their roles, their tokens, the audit log and their notifications are untouched.

### Frontend (display only; the API decides)

- `settings-format.ts`: `assignableMainRoles(canManageRoles)` leaves out Tenant Admin without `role:manage`. `canDisableUser(user, authority)` hides "Disable user" on a Super Admin or Organization Admin row when the admin lacks the matching authority.
- `users-tab.tsx`: "Invite user" needs `settings:manage` **and** `role:assign`. The invite dialog and the "Main role" select offer only `assignableMainRoles`. The main-role section needs both permissions, and for a Tenant Admin target without `role:manage` it shows "Only a Super Admin can change the main role of a Tenant Admin." `settings-page.tsx` passes `canManageRoles` through. No layout changes.

## Out of scope

- Individual user permission management (Plan B): no override model, no `user_permission:*` keys, no change to `buildAccess`/`loadAccess`.
- No migration. No change to role templates or the PRD role matrix.
- `joining-service.ts` disabling a cancelled joiner's pre-joining login does not take the role-administration lock. A joiner holds only the pre-joining restricted access and cannot administer roles, so it cannot remove anyone's role-administration authority; left as it is.

## Tests

Unit (`role-guards.test.ts`, `role-service.test.ts`, `user-service.test.ts`, `access-review-service.test.ts`, web `settings-format.test.ts`) and integration (`role-change-authority.int.test.ts`, new, 33 tests; `role-admin.int.test.ts`, one test updated). Regression checklist:

- [x] Legitimate Super Admin administration: promote to Tenant Admin, demote, invite a Tenant Admin, disable a second Super Admin, each audited once with NT-06 on role changes
- [x] Disabling still revokes every refresh token, and `/me` returns 401 afterwards
- [x] Authorised employee → HR by an assigner (`settings:manage` + `role:assign`)
- [x] Unauthorised promotion to Tenant Admin (403, nothing changed)
- [x] Unauthorised demotion of a Tenant Admin (403, nothing changed)
- [x] Invite without `role:assign` refused; Tenant Admin invite without `role:manage` refused; no login, audit row or email created
- [x] Indirect escalation: invite an HR account, then try to lift it to Tenant Admin (403)
- [x] Self-escalation: own main-role change refused (409)
- [x] Disabling an Organization Admin needs `role:assign`; disabling a Super Admin needs `role:manage`; a plain user can still be disabled with `settings:manage` alone
- [x] Last active Super Admin cannot be disabled (409); an invited Super Admin does not count; a second active one does
- [x] An invited second Super Admin no longer lets the last active one be revoked or moved
- [x] Concurrency: mutual disables (one wins); the last two Super Admins disabling each other (one always remains); demotion racing a promotion (the promotion stands only if it committed first); an invite racing the revoke of its sender's `role:assign` (no login after the revoke)
- [x] Cross-tenant: role change and disable of another tenant's user return 404 and change nothing
- [x] Live grants: a tenant's `hr_admin` template edited to manage roles needs `role:manage` to hand out; authority removed between two requests is gone on the second
- [x] Stale token: a token still saying `tenant_admin` after the grants are gone carries no authority (403)
- [x] Segregation of duties on the main-role change: 409, rolled back
- [x] Organization Admin's assign/revoke is unchanged; it still cannot hand out Super Admin and still has no Settings → Users writes
- [x] Refused writes leave the user, roles, tokens, audit rows and notifications unchanged (`footprint()` compared before and after)
- [x] Negative control: with the pre-fix `user-service.ts` restored, 13 of the first 25 new integration tests fail
- [x] Decision 09-6 (deterministic: the test holds the lock, waits for the request to queue on it, removes the actor's Super Admin role and commits): clone, grant edit, MFA rule, deactivate, reactivate and access-review confirm are refused 403 with roles, grants, assignments, audit rows and notifications unchanged; access-review revoke is refused the same way; a control with authority untouched goes through
- [x] Negative control for 09-6: with `assertMayManageRoles` made a no-op, all 6 `role:manage`-only cases fail (2026-12-05)

## Verification status (2026-12-05)

Local only. No Neon connection was made and no remote database was changed.

- **Passed locally:** `npm run test` (API 104 files, 1,574 tests; web 19 files, 225 tests); `npm run test:integration` against the local embedded Postgres 18 (46 files, 1,839 passed, 33 todo); `npm run lint`; `npm run build`.
- **Passed locally, HTTP smoke against the running stack** (own dev database on `127.0.0.1:54330`, API `:4100`, web `:3100`, `MFA_ENFORCEMENT=off`, seeded demo tenant), 38/38: Super Admin, HR and Employee sign-in; HR employee list; HR and Employee refused Settings → Users; own role change and self-disable refused (409); invites by a Super Admin; `settings:manage`-only actor refused promotion, demotion, invites and disabling a Super Admin, allowed to disable a plain user; an assigner (`+ role:assign`) allowed Employee → HR and an HR invite, refused Tenant Admin promotion, Tenant Admin invite and disabling a Super Admin; last active Super Admin cannot be disabled or demoted (409) while an invited Tenant Admin exists; authority revoked mid-session is gone on the next request. Settings, Core HR employees and Employee pages render (200) for the matching roles.
- **Pending:** `npm run test:integration:neon` (Neon test branch). Not run, because Neon is not yet authorised.
- **Pending:** an interactive browser walkthrough of Settings → Users (the hidden "Invite user" button, the reduced main-role list, the Tenant Admin notice and the hidden "Disable user" action). No browser automation was available. The API checks above do not cover what the screen shows.

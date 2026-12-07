# Individual User Permission Management

> **Status (2026-12-07): P0 implemented and locally verified; ready for local acceptance. NOT formally accepted, not committed, not production-ready.** P0 approved by the product owner (2026-12-06); decisions D-78-1 to D-78-6 in §20, the P0/P1/P2 split in §21. The owner reported their manual functionality testing of P0 as completed (2026-12-07); individual manual results were not provided and are not recorded here. The security close-out and automated verification are §24. **Still pending before formal acceptance:** the PRD author's sign-off on RBAC-OVR-1 (same position as PRD-1 to PRD-5; the product owner's sign-off is recorded, so it did not block implementation), owner confirmation of implementation decisions 78-7 to 78-10, the Neon integration run (`npm run test:integration:neon`; this spec adds migrations and RLS), and the owner's permission to commit.
> Numbering: 78 is free. **77 is also unused.** Fix 09 first proposed `fix/77-…`, but decision 09-7 moved it to the fixes counter, so 77 was never taken. 78 is the number the owner asked for. 77 stays unassigned.

## 1. Overview

Settings → Users gains **User permissions**: per person and per permission, choose **Inherit** (the role result), **Allow** (grant it at a scope) or **Deny** (remove it, whatever the roles say). Roles stay the default and are never edited by this feature. Effective access is computed in the one existing place (`loadAccess` → `buildAccess`), so every route, scope helper, approval rule and `/me` sees the same answer.

**Implements:** RBAC-OVR-1 (`context/prd/amendments/RBAC-OVR-1-individual-user-permissions.md`). It amends PRD §7 rule 8 and extends rules 2, 6 and 7. It also covers PLT-004 (RBAC, extended) and the PLT rule "Nobody can raise their own permissions".
**Depends on:** 25, 26, 26a, 27, 28, 30, 32, 37, 38, 43, fix 09 (all merged in this history).
**Priority:** P0. It is built **before the rest of Phase 2 continues** (owner, 2026-12-06), so it is inserted ahead of spec 49 in the build order.

## 2. Business requirements

- BR-1: Adjust one employee's access without creating a new role for one person or editing a shared role.
- BR-2: Remove a single permission from one person while they keep their role (for example, an HR Admin who must not export).
- BR-3: Grant a single operational permission at a bounded scope (for example, a manager who also views the documents of one branch).
- BR-4: Every change has a reason, is audited, is reviewable, and can be undone (reset to inherited).
- BR-5: Nobody can use this feature to gain more access than they hold, to touch their own access, or to cross tenants.

## 3. User stories

- US-1: As a Super Admin, I open a user's **User permissions** drawer and see their roles, each permission's inherited scope with its source roles, any override, and the effective result.
- US-2: As a Super Admin, I set Deny on `employee:export` for one HR Admin, with a reason. They lose the export on their next request and nobody else is affected.
- US-3: As a Super Admin, I Allow `document:view` at branch "Pune" for one manager, with a reason.
- US-4: As a Super Admin, I search permissions and see protected ones locked, with the reason (for example "Role administration cannot be set per person").
- US-5: As a Super Admin, I reset a user to inherited defaults with one action and a reason.
- US-6: As an affected employee, I am told in-app that my permissions changed (PRD rule 6).
- US-7: As a reviewer, I see active overrides in the access review and confirm or revoke them.
- US-8: As an administrator changing someone's roles, I am told which of their overrides were revoked as no longer valid, or why the change is refused.

## 4. Functional requirements

| ID | Requirement |
|---|---|
| F-1 | Three modes per (user, permission): Inherit (no active row), Allow (row, effect `allow`, scope and target), Deny (row, effect `deny`, no scope). |
| F-2 | **Effective = (role grants ∪ eligible Allows) − Denies**, per §7. Deny takes precedence. |
| F-3 | Only keys the central eligibility policy (§6) marks eligible for that effect may be saved. Keys with no explicit entry are ineligible: **a new permission key is never grantable by default**. |
| F-4 | Allow only at a scope the policy lists for that key, and only within the actor's own effective reach (§8.2). |
| F-5 | Deny always removes the whole permission (every scope, `self` included). No partial or per-record Deny in P0. |
| F-6 | Batch save: many permission changes, one reason, one transaction, all or nothing. |
| F-7 | Reset: revoke every active override of the user, with one reason. |
| F-8 | History: override rows are never deleted. A change revokes the old row and inserts a new one. |
| F-9 | Role changes revalidate the affected users' overrides (§10). |
| F-10 | Access review lists active overrides (§13). |
| F-11 | The affected user is notified in-app (NT-06 path) (decision D-78-2). |
| F-12 | All routes are guarded by `role:manage`, described in OpenAPI (spec 43), and registered in the audit-route registry (spec 42). |

## 5. Permission semantics

### 5.1 Inherit
No active override. The permission is exactly what the user's active roles give, through today's `buildAccess` union.

### 5.2 Allow
One active row `{ permission, effect: allow, scope, target? }`. It is folded into the union as **one more assignment holding one grant**. That is the same code path a role assignment takes, so its reach is computed the same way:

| Allow scope | Contributes | Target |
|---|---|---|
| `all` | scope `all` | none |
| `entity` | `entityIds += target` | one `LegalEntity` of the tenant |
| `branch` | `branchIds += target` | one `Branch` |
| `department` | `departmentIds += target` | one `Department` |
| `team` | `team = true` (live reporting chain of the subject's employee record) | none; needs the subject to have an employee record |
| `self` | `self = true` | none; needs an employee record |

`masked` and `none` are never Allow scopes. The `scope` label (`can()`) stays the widest of all contributions (`widerScope`). **Reach is always computed from the placement sets, never from the rank** (`rbac.ts` comment, `resolveVisibleEmployeeIds`, `coversPlacement`, `canReachEmployee`). This means an Allow at branch B adds exactly branch B. It does not "raise the user to branch level" across other branches, and it does not combine with a role's `department` contribution into anything wider.

### 5.3 Deny
One active row `{ permission, effect: deny }`. After the union is built, the permission is **deleted from the map**, so `can()` → `none` and every scope contribution (team, self, targets, masked) goes. A Deny beats every role grant. Because only one row per permission can be active (§9), a Deny and an Allow never coexist.

### 5.4 What overrides never change
- Tenant scope and RLS.
- `FieldGrant`: protected field reads are `max(role, FieldGrant)` as today. `field:*` keys are not overridable.
- SoD (§12), approval-engine eligibility rules (requester, subordinate line, earlier step, joined, active), own-record refusal, non-delegable list.
- MFA: a Deny never lifts a requirement. Requirements are role-based, plus §14.
- `User.role` (primary role label) and `UserRole` rows.

## 6. Eligibility matrix (all 45 keys in `packages/shared/src/roles.ts`, 2026-12-06), **for approval**

Classes: **A** Allow and Deny permitted · **B** Allow restricted (Deny only) · **C** Deny restricted (Allow only) · **D** individual overrides prohibited · **E** managed through another mechanism (FieldGrant). ⚑ marks a judgement call the owner should confirm.

| # | Key | Class | Allow scopes | Notes |
|---|---|---|---|---|
| 1 | `employee:read` | A | all, entity, branch, department, team, self | Deny also removes the employee's own profile (`self`). |
| 2 | `employee:read-personal` | A | all, entity, branch, department, team, self | `masked` not offered (Auditor-only shaping). |
| 3 | `employee:write` | A | all, entity, branch, department, team, self | **`self` added at approval (owner acceptance case "Employee A", 2026-12-06).** At `self` the existing record code gives exactly the Personal & Contact (mobile number included), Education and Emergency-contact sections of one's own record (`editCapabilities`, `assertSectionWritable`). The official employment fields stay refused for one's own record (`OWN_OFFICIAL_FIELDS` → `ownRecordRefusal`), and employment history, contract notice, bulk import and protected sections keep their own checks. |
| 4 | `employee:import` | B ⚑ | — | Bulk write; own-record protection in import stays. Sensitive. |
| 5 | `employee:export` | B ⚑ | — | Data egress (`*:export` is in the access review's sensitive list). |
| 6 | `org:manage` | B | — | Configuration ("G"). |
| 7 | `attendance:read` | A | all, entity, branch, department, team, self | |
| 8 | `attendance:correct` | A | all, entity, branch, department, team | No `self` (correcting one's own attendance). |
| 9 | `attendance:check-in` | A | self | |
| 10 | `leave:apply` | C ⚑ | self | Deny would block statutory leave applications. Useful Allow: the Auditor template has no self-service keys. |
| 11 | `leave:approve` | A | all, entity, branch, department, team | Deny checks open approval work (§8.5). Leave module not built yet. |
| 12 | `leave:policy` | B | — | Configuration. |
| 13 | `device:map-users` | B | — | Device configuration (biometric track paused). |
| 14 | `report:view` | A | all, entity, branch, department, team | |
| 15 | `report:export` | B ⚑ | — | Data egress. |
| 16 | `settings:manage` | D | — | Security administration: users, invites, sessions, MFA reset, company settings. A Deny on every Super Admin could lock a tenant out of Users. |
| 17 | `role:manage` | D | — | Role administration (owner instruction; PRD rule 4 non-delegable). |
| 18 | `role:assign` | D | — | Same. |
| 19 | `audit:read` | D | — | PRD §7: audit log readable by named roles only; non-delegable. |
| 20 | `audit:export` | D | — | Same. |
| 21 | `document:view` | A | all, entity, branch, department, team, self | |
| 22 | `document:upload` | A | all, entity, branch, department, team, self | |
| 23 | `document:manage` | A ⚑ | all, entity, branch, department | Could be B if it covers type configuration. Confirm in spec 36 code before approval. |
| 24 | `approval:act` | A | all, entity, branch, department, team | Deny checks open steps and delegations (§8.5, §8.6). |
| 25 | `approval:configure` | B | — | Chain configuration and reassignment authority. |
| 26 | `resignation:submit` | C ⚑ | self | Deny would block a person from resigning. |
| 27 | `resignation:manage` | A | all, entity, branch, department | |
| 28 | `policy:configure` | B | — | Configuration. |
| 29 | `onboarding:configure` | B | — | Configuration. |
| 30 | `onboarding:manage` | A | all, entity, branch, department | Deny checks open joining tasks owned only by this person (§8.5). |
| 31 | `holiday:manage` | B | — | Configuration. |
| 32 | `field:salary:read` | E | — | FieldGrant (read lift). |
| 33 | `field:salary:write` | E | — | Role only (Payroll Admin). |
| 34 | `field:bank:read` | E | — | FieldGrant. Protected bank operations. |
| 35 | `field:bank:write` | E | — | Role only. |
| 36 | `field:statutory_id:read` | E | — | FieldGrant. |
| 37 | `field:statutory_id:write` | E | — | Role only. |
| 38 | `field:medical:read` | E | — | FieldGrant. |
| 39 | `field:medical:write` | E | — | Role only. |
| 40 | `field:disciplinary:read` | E | — | FieldGrant. |
| 41 | `field:disciplinary:write` | D | — | Reserved (`RESERVED_PERMISSIONS`). |
| 42 | `payroll:prepare` | D | — | SoD pair; MFA-mandatory template. |
| 43 | `payroll:approve` | D | — | Reserved; SoD; non-delegable. Sensitive payroll approval. |
| 44 | `bank_change:create` | D | — | Reserved; SoD. Protected bank change. |
| 45 | `bank_change:approve` | D | — | Reserved; SoD. |

Totals: A 14 · B 10 · C 2 · D 10 · E 9 = 45. **Platform administration** is not a tenant permission key (`platform_admin` sits outside the role model, `withPlatformAdmin`), so it cannot be overridden by construction.

**Central policy.** A new file, `apps/api/src/lib/access/override-policy.ts`, exports `PERMISSION_OVERRIDE_POLICY: Record<PermissionKey, { allow: boolean; deny: boolean; allowScopes: Scope[]; requiresMfaOnAllow: boolean; lockedReason?: string }>`. Typing it as `Record<PermissionKey, …>` means a new key fails to compile until someone classifies it, and a unit test asserts that every class-D/E key, every `RESERVED_PERMISSIONS` key, every `NON_DELEGABLE_PERMISSIONS` key and every SoD key has `allow: false`. The web reads eligibility from the GET response (§15), never from a copy.

## 7. Effective permission resolution

`buildAccess(input)` gains `overrides?: readonly { permission: string; effect: "allow" | "deny"; scope: Scope | null; scopeEntityId; scopeBranchId; scopeDepartmentId }[]`:

1. Fold role assignments exactly as today.
2. For each Allow: skip it unless `isPermission` and the policy has `allow: true` with `scope ∈ allowScopes` (fail closed at read time, so a policy tightened later disables stale rows at once). Otherwise fold it as a one-grant assignment (targeted scope with no target → contributes nothing, as today).
3. For each Deny: skip it if the key's class is D (defence in depth: a stray row can never strip `role:manage` or `settings:manage`, so the last-admin invariant cannot be broken from here). Otherwise `merged.delete(permission)`.
4. Build `ResolvedGrant`s as today.

`loadAccess` adds a third flat query, `userPermissionOverride.findMany({ where: { userId, revokedAt: null } })`, through the same tenant client (RLS applies). `resolveAccess`, `resolveRoleAdminAuthority`, `withTenant`, `withTenantSession`, `permissionsOf` (`/me`) then return effective results with no further change. A pure helper, `explainAccess(roleAccess, overrides)`, returns per-key `{ inherited, override, effective }` for the drawer. It is used by the GET route only, never for authorisation.

## 8. Security requirements and administrative authority

### 8.1 Guards (every write, inside one `tenantTransaction`)
1. Route: `withTenant(handler, { permission: "role:manage" })`.
2. `lockRoleAdministration(tx, tenantId)`, then `assertMayManageRoles(await resolveRoleAdminAuthority(tx, actorId))` (re-read in the lock, Fix 09 decision 09-6).
3. Subject is loaded through the tenant client: another tenant's user → **404**. Disabled subject → 409 (menu hidden too). Invited subject → allowed (pre-configure).
4. **Self-modification refused:** `subject.id === actor.id` → 403 "You cannot change your own permissions".
5. **Protected administrators:** a subject who holds `role:manage` or `role:assign` may be modified only by an actor who could revoke those roles from them (`assertMayDisableHolder` logic). In P0 every actor holds `role:manage`, so this means "a Super Admin may adjust another Super Admin's *operational* permissions". Their administrative keys are class D in any case. **Decision D-78-4** offers the stricter alternative (refuse overrides on any role administrator).
6. Reason: the shared `reasonSchema` (same rule as role administration). Required on save, reset, access-review revoke and confirm.
7. Actor MFA step-up (§14).

### 8.2 Escalation guard for Allow
The actor's effective access (re-read in the lock) must **cover** the Allow:

| Allow | Actor must hold the same permission with |
|---|---|
| `all` | scope `all` |
| `entity E` | `all`, or `E ∈ entityIds` |
| `branch B` | `all`, or `B ∈ branchIds`, or `branch(B).legalEntityId ∈ entityIds` (the only containment the schema expresses) |
| `department D` | `all`, or `D ∈ departmentIds` (departments are not nested in branches or entities) |
| `team` | `all` (a reporting chain changes over time and cannot be bounded by a placement) |
| `self` | `canReachEmployee(actorAccess, permission, subject.employeeId)` |

The check uses placement sets, never `SCOPE_RANK`. An actor cannot Allow a key they do not hold. Targets must belong to the tenant (composite FKs plus a tenant-client lookup → 404) and be `active`.

### 8.3 Deny authority
Any actor passing §8.1 may Deny an eligible key. Removing access is not escalation, but the checks in §8.5 still apply.

### 8.4 Last active administrator
Class D covers `role:*` and `settings:manage`, and read-time step 3 ignores any Deny on them, so no override can reduce a Super Admin's administrative authority. `assertNotLastSuperAdmin` is unchanged and still runs on role revocation, main-role change and disable.

### 8.5 Open responsibilities (Deny, and revocations that remove an Allow)
Inside the transaction, before committing:
- `approval:act` / `leave:approve` removed → for each **pending step** assigned to the subject (and each pending step they could decide as an active delegate), run the engine's `stillEligible` with the post-change access. If any step would have no eligible approver → **409** naming the count and request ids ("Reassign their N open approvals first"). **Decision D-78-3** offers the alternative: re-route in the same transaction through `resolveReplacementAbove` / `resolveHrApprover`, audited.
- `onboarding:manage` removed → refuse (409) if the subject is the only eligible owner of open joining tasks.
- Hook: `registerOverrideResponsibilityCheck(permission, fn)` so later modules (leave 60, regularisation 54) add their own checks without editing this module.

### 8.6 Delegation
`delegateIneligibility` borrows the delegator's reach. P0 adds this rule: a delegate whose own effective access has `approval:act` denied is ineligible to act as a delegate. Denying the delegator's `approval:act` already removes the reach they lend (it is read through `loadAccess`).

## 9. Database design (proposed; **no migration is created in this preparation**)

```prisma
enum PermissionOverrideEffect { allow deny }
enum PermissionOverrideEndReason { changed reset revoked access_review revalidation }

/// Individual Allow/Deny on top of a user's roles (spec 78, RBAC-OVR-1). Append-only history: rows are never
/// deleted; ending one sets the revocation columns exactly once. At most one active row per (user, permission).
model UserPermissionOverride {
  id                String                    @id @default(cuid())
  tenantId          String
  userId            String
  permission        String                    // validated against PERMISSION_OVERRIDE_POLICY in the app
  effect            PermissionOverrideEffect
  scope             GrantScope?               // allow only
  scopeEntityId     String?
  scopeBranchId     String?
  scopeDepartmentId String?
  reason            String
  createdBy         String                    // user id, same precedent as UserRole.grantedBy
  createdAt         DateTime                  @default(now())
  revokedAt         DateTime?
  revokedBy         String?                   // user id or "system"
  revokeReason      String?
  endReason         PermissionOverrideEndReason?

  user       User        @relation(fields: [tenantId, userId], references: [tenantId, id], onDelete: Restrict)
  entity     LegalEntity? @relation(fields: [tenantId, scopeEntityId], references: [tenantId, id], onDelete: Restrict)
  branch     Branch?     @relation(fields: [tenantId, scopeBranchId], references: [tenantId, id], onDelete: Restrict)
  department Department? @relation(fields: [tenantId, scopeDepartmentId], references: [tenantId, id], onDelete: Restrict)

  @@index([tenantId, userId])
  @@index([tenantId, permission])
}
```

Migration SQL beyond Prisma:
- **Prerequisite uniques:** `User` and `LegalEntity` have no `@@unique([tenantId, id])` today (Branch and Department do). Add both. They are additive unique indexes, and `User.tenantId` being nullable does not stop a composite FK from a non-null `tenantId`.
- **Active uniqueness:** `CREATE UNIQUE INDEX … ON "UserPermissionOverride"("tenantId","userId","permission") WHERE "revokedAt" IS NULL`. The hot-path read uses `("tenantId","userId") WHERE "revokedAt" IS NULL` as a partial index.
- **Checks:** `effect='deny'` ⇒ scope and all targets null. `effect='allow'` ⇒ `scope IN ('all','entity','branch','department','team','self')`, exactly one target when the scope is targeted and none otherwise. `length(trim(reason)) >= 3`. Revocation columns all null or `revokedAt`, `revokedBy` and `endReason` all set.
- **RLS:** `ENABLE` + `FORCE ROW LEVEL SECURITY`, tenant policy on `app.tenant_id` (spec 23 checklist).
- **Grants:** `hrms_app` gets `SELECT, INSERT` and `UPDATE ("revokedAt","revokedBy","revokeReason","endReason")`. No `DELETE`, no `TRUNCATE`. `hrms_platform` gets `SELECT` only (login-time MFA state, §14).
- **History trigger:** refuse `DELETE`, and refuse `UPDATE` that changes any column other than the four revocation columns or that touches an already-revoked row (the spec 28 / spec 48 trigger pattern).
- **No changes** to `RoleDefinition`, `RoleGrant` or `UserRole`.
- **No expiry column in P0.** Temporary permissions are P1 and arrive as an additive nullable `expiresAt` plus a scan job. Adding the column now with a "must be null" check is the alternative. It is rejected because it ships a dead column.

**Rollback:** the table is additive, so `prisma migrate` down means dropping the table, enums and two unique indexes. Order matters: first deploy code that no longer reads the table (because `loadAccess` reads it on every request), then drop. Dropping loses the override history rows, but every change is also in `AuditLog`, which is immutable. **There is deliberately no runtime kill switch:** ignoring overrides would re-grant every Deny.

## 10. Role-change revalidation

**Triggers** (all already hold `lockRoleAdministration` in one transaction): assign role, revoke role (Users tab and access review), main-role change, invite (new user: no rows), role grant edit (every holder), role deactivate/reactivate (every holder), and disable. Disable keeps the rows: the user cannot sign in, and their rows are listed again if they are re-enabled.

**Procedure:** `revalidateOverrides(tx, userIds, trigger, actor)` runs **after** the triggering write and **before** commit, reading the post-change state. Each active override gets one outcome:

| Check | Outcome |
|---|---|
| Key or effect no longer eligible, or scope no longer in `allowScopes` | **revoke** (`endReason=revalidation`) |
| Allow target inactive or no longer the tenant's | **revoke** |
| Allow at `team`/`self` but the user has no employee record | **revoke** |
| Subject is now a role administrator and decision D-78-4 = strict | **revoke** all |
| SoD conflict across new roles ∪ Allows | **refuse the trigger** (409, pair named), as today |
| Removing an Allow (or keeping a Deny) leaves open approval steps or tasks with no eligible actor (§8.5) | **refuse the trigger** (409) |
| MFA | no revalidation needed: requirements are evaluated per request (§14) |
| Allow now redundant (roles already cover it) / Deny now has no effect | **keep**, shown as "No effect currently" in the drawer |

Revocations write the revocation columns, one `user_permission.revoke` audit row each (source of the trigger, `revokedBy` = actor, reason "Revoked automatically after <trigger>: <rule>"), and the affected-user notice, all in the same transaction. If any check refuses, the **whole** role change rolls back and nothing is revoked. The trigger's response gains `revokedOverrides: { userId, permission, rule }[]` so the dialog can tell the admin. Invalid access is therefore never silently kept, and valid overrides are never silently dropped.

## 11. Existing authorization paths that read raw role grants (inventory, 2026-12-06)

These paths bypass `loadAccess`, so they would ignore overrides:

| Path | Today | Spec 78 action |
|---|---|---|
| `lib/notify/notify.ts` `resolveUsersWithPermission` | role grants only | Candidates = role holders ∪ Allow holders, then filter by effective access (`loadAccess` + `hasPermission`). |
| `lib/auth/auth-notices.ts` `notifyHrOfReset` | `employee:write` at `all` via role grants | Same treatment. |
| `modules/onboarding/owners.ts` `onboardingManagerUserIds` | pre-filters role holders, then `loadAccess` | Add Allow holders to the pre-filter (Deny is already honoured). |
| `modules/onboarding/owners.ts` `rolePoolUserIds` | role membership only | Also filter by effective `onboarding:manage` (a Deny must exclude them). |
| `lib/access/role-guards.ts` `assertUsersConflictFree` | role grants | Role grants ∪ active Allows (Deny ignored). |
| `modules/settings/access-review-service.ts` `listAccessReview` | role assignments | Add override items (§13). |
| `lib/mfa/enforcement.ts` `requiresMfaRoleWhere` | role rows | Also: active Allow on a `requiresMfaOnAllow` key (§14). |
| `lib/approvals/routing.ts` `holdersOfRoles`, `hrCandidateUserIds` | membership-based candidate lists | **No change:** every candidate then passes `ineligibility` → `loadAccess`, so a Deny is honoured. |
| `modules/settings/user-service.ts` (disable held grants), `role-service.ts`, `primary-role.ts` `primaryRoleGrants` | role/template grants for `role:*` authority | **No change, intentionally role-only:** `role:*` is class D. |
| Web | `/me` `permissions` | Effective automatically. `assignableMainRoles` / `canDisableUser` stay display-only (API decides). |

Every other consumer (`withTenant`, `with-tenant.ts`, `auth/service.ts`, `import-commit-job.ts`, `document-expiry.ts`, `resignations/service.ts`, `approvals/engine.ts`, `scope.ts` helpers, field protection's `can()`) already goes through `loadAccess` / `Access`. An integration test asserts that a Deny reaches each module family (§19).

## 12. Separation of duties

- Pairs remain those in `SOD_CONFLICTS` (`lib/access/sod.ts`). Every SoD key is class D in P0, so an Allow cannot create a conflict today. The check is still extended (role grants ∪ Allows) so a future eligible key cannot slip past.
- A Deny never cures a conflict: conflicts are evaluated without subtracting Denies.
- Approval-engine SoD (`findSodConflict(permissionsOfAccess(access))` in routing) reads effective access. That is acceptable because Denies only remove keys, and the role-save check above stays the stricter gate.

## 13. Access review integration

- `listAccessReview` adds one item per **active Allow** (every Allow is an exception to the role model) and per active Deny of a sensitive key, with `kind: "override"`, the permission, effect, scope/target, who set it and when, and the last confirmation. Rows are sorted with role items, oldest confirmation first.
- New routes confirm and revoke (§15), with a reason. Confirm writes `access_review.confirm` on `recordType: "UserPermissionOverride"`. Revoke ends the row (`endReason=access_review`). Reviewing one's own overrides is refused. Both re-read `role:manage` in the lock (as 09-6).

## 14. MFA integration

- **Actor:** every override write requires that the actor has a **confirmed factor** when `mfaPolicy.enforceRequired`, whatever their role. A custom role edited to hold `role:manage` is not MFA-mandatory today, so this closes that gap for this feature. Refusal: 403 `MFA_ENROLLMENT_REQUIRED`.
- **Subject:** requirements stay role-based. A Deny never lifts one. If any key is marked `requiresMfaOnAllow` (decision D-78-5; P0 proposal is none), an active Allow on it makes the subject MFA-required through `tenantMfaState` / `assertTenantMfaSatisfied` (login + per request).
- `MFA_ENFORCEMENT=off` behaves as today (local and tests only, refused in production).

## 15. API design

All under `/api/settings`, `withTenant({ permission: "role:manage" })`, a `describeRoute()` entry each (settings `openapi.ts`), and audit-route-registry entries asserting the action.

| Method & path | Body | Returns | Errors |
|---|---|---|---|
| `GET /users/:id/permissions` | — | `{ user, roles[], permissions[{ permission, category, inherited{scope, sources[{roleName, scopeLabel}]}, override{id, effect, scope, target{kind,id,name}, reason, createdBy, createdAt} \| null, effective{scope, label}, eligibility{allow, deny, allowScopes[], lockedReason?}, noEffect }], fingerprint, editable, notEditableReason? }` | 404 |
| `PUT /users/:id/permissions` | `{ reason, fingerprint, changes: [{ permission, mode: "inherit" \| "allow" \| "deny", scope?, targetId? }] }` (≤ 45 changes, unique permissions, strip unknown keys) | the GET payload + `notified: boolean` | 400 validation/ineligible · 403 self / authority / protected / MFA · 404 · 409 stale fingerprint, SoD, open responsibilities |
| `POST /users/:id/permissions/reset` | `{ reason, fingerprint }` | the GET payload | 403 · 404 · 409 |
| `GET /users/:id/permissions/history` | — | override rows, newest first (P0 basic list) | 404 |
| `POST /access-review/overrides/:overrideId/confirm` | `{ reason }` | 204 | 403 own · 404 |
| `POST /access-review/overrides/:overrideId/revoke` | `{ reason }` | 204 | 403 · 404 · 409 (§8.5) |

`fingerprint` is base64url SHA-256 of the user's active override rows (the spec 48 pattern), so a stale drawer cannot overwrite a concurrent change. Shared Zod schemas and types go in `packages/shared/src/roles.ts` (or a new `user-permissions.ts`). `AccessReviewItem` gains `kind`.

## 16. Audit requirements

One `writeAudit` per save in the same transaction: action `user_permission.update`, `recordType: "User"`, `recordId: subjectId`, `diff: { "<permission>": { from: "inherit" | "allow:<scope>[:<targetId>]" | "deny", to: … } }`, `reason`. Reset: `user_permission.reset` with the same diff shape. Revalidation and access-review revoke: `user_permission.revoke` on `recordType: "UserPermissionOverride"`. Register `UserPermissionOverride` in `modules/settings/record-registry.ts` so Settings → Audit names it. Refusals that matter for forensics (escalation attempt, self-modification) are 403s with no audit row, consistent with role administration today.

## 17. Frontend design

- **Entry:** Settings → Users → row ⋯ menu. The order becomes **User permissions** (new, shown when the viewer holds `role:manage`), **Manage roles**, separator, **Sign out of all devices**, **Reset two-factor authentication**, **Disable user**. Existing items keep their conditions. `showMenu` becomes `!isSelf && status !== disabled && (canAssignRoles || canManageUsers || canManageRoles)`. No new sidebar item or Settings tab.
- **Drawer:** new `user-permissions-sheet.tsx` on the existing `Sheet` (right side, like `role-grants-sheet.tsx`, `policy-version-sheet.tsx`). It mounts fresh each time it opens.
  - Header: name, email, status badge, primary role, assigned roles with scope targets (`scopeTarget` from `settings-format.ts`).
  - Toolbar: permission search (`Input`), "Show overrides only" (`Switch`).
  - Body grouped by category. No category concept exists in code today (the Roles screen lists keys flat), so categories are derived from the key prefix: Employees, Organisation, Attendance, Leave, Devices, Reports, Settings, Roles, Audit, Documents, Approvals, Resignation, Policies, Onboarding, Holidays, Protected fields, Payroll. The labels go in `settings-format.ts` (`PERMISSION_CATEGORY_LABELS`).
  - Row: key and description · inherited scope `Badge` (tooltip lists source roles) · mode `Select` (Inherit / Allow / Deny, options filtered by `eligibility`) · when Allow: scope `Select` (`SCOPE_LABELS`, `SCOPE_HINTS`) + target `Combobox` (the entity/branch/department options Manage roles already loads) · effective `Badge` · "No effect currently" hint · lock icon + `lockedReason` for ineligible keys. Under `sm`, rows stack as cards (as in the role grants sheet).
  - Footer: **Reset to inherited** (`AlertDialog` + `ReasonField`), **Review changes** → summary step (diff list, like `diffGrants`) with the required `ReasonField` → **Save**.
  - Errors: `ApiError` messages shown inline (`CircleAlert`) plus a toast. 409 stale → "Someone else changed these permissions. Reload." 409 open approvals → the server message.
- Manage roles dialog: shows `revokedOverrides` from the response after a role change.
- Access review page: an override row variant with Confirm and Revoke.

## 18. Acceptance criteria (Given/When/Then)

1. Given HR Admin H with no overrides, when the Super Admin opens H's User permissions, then every key shows Inherit and effective equals H's role grants.
2. Given H, when the Super Admin saves Deny `employee:export` with a reason, then H's next `GET /api/core-hr/employees/export` is 403, H's `/me` lacks `employee:export`, another HR Admin still exports, `RoleGrant` rows are unchanged, one `user_permission.update` audit row exists, and H has an in-app notice.
3. Given manager M (team), when the Super Admin Allows `document:view` at branch P, then M sees documents of employees in branch P and of their team, and nothing in branch Q.
4. Given an actor whose `employee:read` reaches only branch P, when they try to Allow `employee:read` at branch Q, then 403 and nothing is saved.
5. Given any actor, when they change their own permissions, then 403.
6. Given a user of tenant B, when tenant A's Super Admin calls any override route with that id, then 404, and a smuggled `tenantId` is ignored.
7. Given key `role:manage`, `role:assign`, `settings:manage`, `audit:*`, `payroll:*`, `bank_change:*` or `field:*`, when an override is submitted, then 400 naming the lock reason.
8. Given approver X with an open approval step that nobody else could take, when the Super Admin Denies X's `approval:act`, then 409 naming the open request (D-78-3 option A).
9. Given user U with Allow `employee:read` at `team`, when U's employee link is removed, then the Allow is revoked with a `user_permission.revoke` audit row in the same transaction. **As implemented (decision 78-7):** no app path changes a link, so the database refuses any change of U's employee link while a Team or Self Allow is active (re-link, unlink, the FK's `ON DELETE SET NULL`); the rows must first be ended through the service, which audits and notifies. A stale Team/Self Allow on a login with no employee contributes nothing (decision 78-8).
10. Given a role change that would create an SoD conflict with an Allow, when it is saved, then 409 naming the pair and nothing changes.
11. Given U with overrides, when the Super Admin resets U, then every active row is revoked (`endReason=reset`), effective equals roles, and one audit row and one notice exist.
12. Given an active Allow, when the access review is opened, then it is listed. Confirm writes `access_review.confirm`, and revoke ends it.
13. Given an actor with `role:manage` whose role is revoked while their override save waits for the lock, when it proceeds, then 403 (Fix 09 lock-held pattern).
14. Given MFA enforcement on and an actor without a confirmed factor, when they save an override, then 403 `MFA_ENROLLMENT_REQUIRED`.
15. Given a new employee, when invited with a role, then they have no override rows and their access equals the role.
16. Given a concurrent change, when a save carries a stale fingerprint, then 409 and nothing changes.
17. Given `hrms_app`, when it tries to DELETE an override row or UPDATE a non-revocation column, then the database refuses.

## 19. Regression and security tests

- **Unit:** `buildAccess` with overrides (Allow targeted/team/self/all; Deny beats roles; ineligible Allow ignored; class-D Deny ignored; team/self without employee contributes nothing); the policy completeness test (every key classified; D/E/reserved/non-delegable/SoD keys have `allow: false`); the escalation coverage matrix (§8.2); `explainAccess`; revalidation outcome table (§10); web `settings-format` helpers (categories, diff).
- **Integration (`user-permissions.int.test.ts`, `user-permission-revalidation.int.test.ts`):** AC 1–17; RLS (cross-tenant invisible as `hrms_app`, no DELETE, trigger); a Deny honoured in each family (core-hr read/write/export, documents, attendance read, approvals routing + decide + delegate, onboarding owners, notify visibility, `/me`); the raw readers in §11 updated; Fix 09 suites still green (`role-change-authority`, `role-admin`, `roles`, `permissions`); `prd-matrix-gate` and `role-template-matrix` unchanged (templates untouched); AC-01 isolation sweep includes the new routes; OpenAPI coverage; audit-route registry.
- **Performance:** `npm run perf:baseline --workspace=apps/api` before and after (one extra indexed query per request).
- **Manual:** browser walkthrough of the drawer, menu order, mobile layout, errors.

## 20. Decisions (approved by the product owner, 2026-12-06)

| # | Question | Decision |
|---|---|---|
| D-78-1 | Eligibility matrix (§6). | **APPROVED as classified** (A Allow and Deny · B Deny only · C Allow only · D protected, no overrides · E stays on `FieldGrant`), with one refinement the owner's acceptance case requires: `employee:write` also offers `self` (§6 row 3). An Allow never bypasses own-record rules, contract-notice protection, official-field protection, statutory/bank controls, document ownership, approval eligibility, tenant isolation, SoD, MFA or workflow authorisation. Unknown and newly added keys are ineligible until classified (the policy is a `Record<PermissionKey, …>`, so a new key fails to compile until it is). |
| D-78-2 | Affected-user notice in P0? | **P0: minimal in-app notice** to the affected user when their individual permissions are added, changed, revoked or reset, through the existing `notify()` infrastructure. A dedicated in-app-only type (`USER-PERMISSION-CHANGED`, mandatory security category) is used, because NT-06 also emails. **Email, digest, manager copies and other advanced notices stay P1.** |
| D-78-3 | Removing access with open approval steps. | **(A) Refuse with 409** naming the blocking requests when a change would leave a pending approval step with an approver who is no longer eligible. Checked inside the same transaction, after the change is written. **No automatic re-routing in P0.** |
| D-78-4 | Overrides on another administrator. | **(A) Allowed** for an authorised administrator, under every Fix 09 restriction: no self-modification, no cross-tenant change, no change beyond the actor's own authority, a protected administrator (holder of `role:manage`/`role:assign`) only by an actor who could revoke those roles (`assertMayDisableHolder`), no escalation, and role-administration keys are class D. Same lock and live authority re-read. |
| D-78-5 | MFA. | **Not required for every ordinary Allow.** Permission administration obeys MFA enforcement (actor needs a confirmed factor while enforcement is on); existing mandatory requirements stay; an Allow of an MFA-protected capability (`requiresMfaOnAllow`) makes the subject MFA-required; a Deny never removes a requirement; `MFA_ENFORCEMENT=off` stays local/test only. In P0 no eligible key is MFA-protected (every MFA-mandatory-only key is class D or E), and a unit test keeps that derivation honest. |
| D-78-6 | One active override per (user, permission). | **APPROVED.** Multiple target-specific overrides for one key are deferred (P2). |
| D-78-7 | Spec number. | The owner refers to this work as Spec 78; 77 stays unassigned. |

## 21. Implementation phases

| Priority | Item |
|---|---|
| **P0** | RBAC-OVR-1 sign-off · policy file + matrix · migration (table, uniques, checks, RLS, grants, trigger) · `buildAccess`/`loadAccess` resolution · escalation, self, protected-admin, lock and MFA guards · API (GET, PUT, reset, basic history) · drawer + menu item · reset · audit + record registry · in-app notice (D-78-2) · SoD extension · open-responsibility checks · access review rows · role-change revalidation · raw-reader fixes (§11) · OpenAPI + audit registry · tests (§19) · perf baseline |
| **P1** | Temporary permissions · permission expiry (`expiresAt` + scan job) · advanced permission notifications (email, digest, manager copy) · advanced permission comparisons (user vs role vs another user) · advanced audit history UI · separately approved field-level enhancements |
| **P2** | Bulk individual permission management · individual employee record exclusions · override templates · scheduled activation · approval-gated override changes · advanced permission analytics and reports · multi-target Allow (D-78-6) |

Nothing deferred is deleted. It stays listed here and in `todos.md` when P0 closes.

## 22. Proposed implementation sequence (one branch, `feature/78-individual-user-permissions`, one commit)

1. Copy this spec to `current-feature.md`. Log RBAC-OVR-1 and the D-78 answers in `decisions-made.md`.
2. `override-policy.ts` + completeness tests.
3. Migration + Prisma model (`npm run db:migrate`, local only) + RLS/grant/trigger integration tests.
4. `buildAccess` overrides + `loadAccess` query + unit tests. Run Fix 09 / role suites.
5. Service `modules/settings/user-permission-service.ts`: guards, escalation, save/reset, revalidation, responsibility checks.
6. Wire revalidation into `role-service.ts` (assign, revoke, grant edit, deactivate/reactivate) and `user-service.ts` (main role, disable).
7. Raw-reader fixes (§11), SoD extension, MFA extension, delegation rule.
8. Routes, Zod schemas, OpenAPI entries, audit-route registry, record registry, notice.
9. Access review rows and routes.
10. Web: menu item, drawer, access-review row, Manage roles revoked-overrides notice.
11. `npm run test`, `npm run test:integration`, `npm run lint`, `npm run build`, perf baseline, browser walkthrough. Update `prd-traceability.md` (amendment row) in the same commit. Ask before committing.

## Testing checklist

- [x] AC 1–17 (§18) — automated in `user-permissions.int.test.ts` and the unit suites (AC 9 as amended by decision 78-7); see §24
- [x] Unit and integration suites in §19 — local embedded PostgreSQL, 2026-12-07 (§24)
- [x] Fix 09 suites and PRD matrix gates unchanged — `role-change-authority`, `role-admin`, `roles`, `permissions`, `prd-matrix-gate`, `role-template-matrix` all pass
- [x] Perf baseline recorded — `context/perf-baseline.md`, "Spec 78" section
- [x] Browser walkthrough — the owner's manual functionality testing, reported completed 2026-12-07 (results not itemised)
- [ ] Neon integration run (`npm run test:integration:neon`) — not run (local-only instruction)
- [ ] PRD-author sign-off on RBAC-OVR-1 — pending

## 23. Implementation notes (P0, 2026-12-06, uncommitted)

Deviations from the draft above, each deliberate:

1. **`employee:write` offers `self`** (D-78-1, owner acceptance case). Only the Personal & Contact, Education and Emergency-contact sections of one's own record open; official fields stay refused (`OWN_OFFICIAL_FIELDS`).
2. **In-app notice type `USER-PERMISSION-CHANGED`** (security, in-app only) instead of NT-06, because NT-06 also emails and email is P1 (D-78-2).
3. **Open-responsibility check** compares work covered *before* the change with work covered *after* it, so a person already ineligible for a step is not a reason to refuse an unrelated change. Only approvals are checked in P0; onboarding tasks are ownership-based and cannot be stranded by a Deny. The hook `registerOverrideResponsibilityCheck` is in `lib/access/override-responsibilities.ts`.
4. **Role changes** run revalidation and the open-approval check only for users who hold active overrides; role changes of other users behave exactly as before.
5. **Access review** returns overrides as a separate `overrides` array on `GET /api/settings/access-review` (not a `kind` on `AccessReviewItem`), so the existing rows are unchanged. Confirm takes a required reason. **Every** active override is listed, Denies of any key included (decision 78-9, the amendment's wording; §13 above had said sensitive Denies only).
6. **TRUNCATE**: owner-only, as on AuditLog (spec 28). The first migration added a statement trigger; the follow-up `20261206100100_user_permission_override_truncate` drops it because the integration teardown truncates as the owner. Row DELETE/UPDATE stay refused for every role.
7. **Self-modification** is 403 (role assign/revoke use 409 for the same rule); own access-review confirm of an override is 403.
8. ~~Not done in P0: `revokedOverrides` in role-change responses; revalidation on employee-link changes.~~ Closed 2026-12-07 (§24): role-change responses carry `revokedOverrides` (decision 78-10); employee-link changes are refused at the database while a Team/Self Allow is active (78-7). Still deliberately unchanged: `rolePoolUserIds` (onboarding task pools are role routing, not a permission check; task completion is ownership-based).

Files: `packages/shared/src/user-permissions.ts`; `apps/api/src/lib/access/{override-policy,override-responsibilities}.ts`; `apps/api/src/modules/settings/{user-permission-service,override-revalidation,user-permission-notice}.ts`; `apps/web/src/app/(dashboard)/settings/user-permissions-sheet.tsx`; migrations `20261206100000_user_permission_overrides`, `20261206100100_user_permission_override_truncate`, `20261207100000_user_employee_link_override_guard` (2026-12-07, decision 78-7). Tests: `override-policy.test.ts`, `rbac-overrides.test.ts`, `user-permission-service.test.ts`, `lib/mfa/enforcement.test.ts` (2026-12-07), `integration/user-permissions.int.test.ts`.

## 24. Security close-out and verification (2026-12-07, local only, uncommitted)

### 24.1 Gaps closed

| Gap | Resolution |
|---|---|
| Overrides not revalidated when a login's employee link changes | No app path changes a link (set at invite only). The trigger `User_employee_link_override_guard` (migration `20261207100000_user_employee_link_override_guard`) refuses any change of `User.employeeId` while the login holds an active Team or Self Allow, for every role and path, the FK's `ON DELETE SET NULL` included (decision 78-7). Additive: one function, one trigger; no table, column, grant or `schema.prisma` change. |
| Stale Team/Self overrides applying to a wrongly linked employee | Together with the trigger: `buildAccess` ignores a Team/Self Allow when the login has no employee record — no reach and no scope label (decision 78-8). A stale row therefore never applies to nobody, and can never move to a new employee. |
| Access review did not list every active override | Lists every active Allow and Deny of any key (decision 78-9). Revoking a Deny there restores the role's access (tested). |
| Recipient MFA for an Allow of an MFA-protected capability | Already wired into `tenantMfaState` / `assertTenantMfaSatisfied` (sign-in and every request). `isMfaRequired` now takes the key list as a parameter so the Allow path is unit-tested (`lib/mfa/enforcement.test.ts`) while P0's list is empty; `override-policy.test.ts` keeps the list honest against the templates. |
| Role-change responses did not show revoked overrides | `revokedOverrides` on assign, revoke, main-role change, grant edit and access-review revoke, documented in OpenAPI with samples; shown by Manage roles, toasted by the grants sheet and access review (decision 78-10). |
| Raw role-grant consumers | Re-swept: every reader in §11 resolves effective access (`allowHolderIds` + `keepEffectiveHolders`, `loadAccess`, SoD reads Allows) or is intentionally role-only (`role:*` / `settings:manage` authority, last-Super-Admin count, onboarding role pools, approval candidate lists that then pass `ineligibility` → `loadAccess`). No other `buildAccess` caller outside `access.ts`, test support and OpenAPI samples. |

Test fixes found by the first execution (tests written before the owner's manual testing had never run): unit mocks gained the `userPermissionOverride` delegate (with-tenant, role-guards, notify, access-review, role/user services); the audit-route registry named the wrong service for override confirm; the isolation sweep's override fixture collided with the one-active-row index; the Spec 78 integration test read `/me` permissions at the wrong path and sent a partial PATCH body (now a full one, so the own-record rule is what refuses it).

### 24.2 Automated results (local embedded PostgreSQL; Neon not used)

| Command | Result |
|---|---|
| `npm run test` | API 109 files / 1,655 tests passed; web 20 files / 240 tests passed |
| `npm run test:integration` | 1,940 passed (incl. one Spec 78 test added after the full run and run on its own), 33 todo, **5 failed — none in Spec 78**: `mobile-number.int.test.ts` (3) and `profile-change.int.test.ts` (1) fail on the uncommitted mobile-number change (self-service phone now needs `employee:write` at self, which the plain Employee role does not have; test expectations differ); `holidays-routes.int.test.ts` (1) expects the old CSV date message the uncommitted holiday-import change replaced. Both changes predate Spec 78 (saved baseline). `audit-completeness.int.test.ts` was re-run alone (23/23) after a Windows worker crash (exit 0xC0000409) in the full run. |
| `user-permissions.int.test.ts` | 20/20 |
| `npm run lint` | API (tsc + eslint) and shared (tsc) pass; **web fails on one pre-existing error** in `ess/leave/my-leave-page.tsx` (setState in effect, uncommitted Spec 48 follow-up work, not Spec 78) |
| `npm run build` | passes (shared, web, api) |
| `node scripts/verify-traceability.mjs` | OK — 225 rows · 41 Done · 22 Partial · 162 Not started |
| `npm run perf:baseline` (baseline file, 2 runs) | see `context/perf-baseline.md` "Spec 78" |

### 24.3 Security acceptance (evidence)

Individual Allow affects only the selected user, Deny beats inherited roles, Inherit and Reset restore role behaviour with history kept (`endReason`), shared templates unchanged, new employees inherit, next-request effect, protected keys refused, self-modification refused, cross-tenant 404, no Allow beyond the actor's reach, own-record / official-field and contract-notice refusals hold under an `employee:write` Self Allow, statutory/bank (`field:*`, `bank_change:*`, `payroll:*`) class D/E, open approvals 409 (D-78-3), delegate with denied `approval:act` ineligible, stale-fingerprint 409, lock-held live authority re-read, append-only history at the database — `user-permissions.int.test.ts`, `rbac-overrides.test.ts`, `override-policy.test.ts`, `user-permission-service.test.ts`, `enforcement.test.ts`, `role-guards.test.ts`, plus the unchanged Fix 09, isolation (AC-01 sweep incl. the override routes), RLS, tenant-scope, notice-contract-authz, own-record-import and audit suites.


### 24.4 Closure pass (2026-12-07, after the owner's manual testing; local only, uncommitted)

**Manual testing:** completed by the owner (reported 2026-12-07). Individual scenario results were not itemised and are not recorded here.

**The five integration failures from §24.2 — root causes (no application code was changed for them, no permission was weakened):**

| Failure | Root cause | Kind | Correction |
|---|---|---|---|
| `mobile-number` — "an employee with personal write at self adds and updates their own number…" | The PATCH succeeded (204). The writer fixture had `templates: []`, so it held `employee:write` at `self` but no `employee:read`, and its GET of its own record was refused — a login no real setup produces | Outdated fixture | The writer is an ordinary employee (Employee template: read at `self`) plus the Self-write role |
| `mobile-number` — "revoking personal write removes the self-service number…" | Same fixture (the GET after revocation) | Outdated fixture | Same |
| `mobile-number` — "refused for a login with no employee record…" (expected 403, got 204) | `createUser` links a new employee by default, so the "outsider" HR login had its own employee record and HR's `employee:write`: the 204 was that login correctly changing its OWN number in its own tenant | Fixture did not model the case | An HR login with `withEmployee: false` in the same tenant; asserts 403 `FORBIDDEN`, nothing stored, no audit row |
| `profile-change` — "audits direct phone edits…" (expected 409, got 403) | The Spec 40 test relied on decision 40-1 (every employee saves their phone directly). The mobile-number change gates it on `employee:write` reaching one's own record; the plain Employee role has none | Intentional contract change, confirmed by the owner — recorded as decision 40-1a | The test asserts the plain-employee 403, then grants personal write at Self and checks the duplicate warning, reason and audit row as before |
| `holidays-routes` — CSV preview (expected "not a real date") | The import now also accepts DD-MM-YYYY and DD/MM/YYYY; the old "not a real date as YYYY-MM-DD" would be wrong. The new message (`"<value>" is not a valid date. Use YYYY-MM-DD (2027-01-26) or DD-MM-YYYY (26-01-2027)`) is accurate and matches the OpenAPI description and the import panel | Outdated expectation | Expectation updated; the OpenAPI sample still showed the old text and was updated; a unit test pins `normalizeImportDate` (accepted shapes, impossible days still refused, M/D/YYYY never guessed) |

New coverage: `user-permissions.int.test.ts` — an individual Allow of `employee:write` at Self opens the mobile number and the personal section (own record only; another record is 404) while a legal-name change stays an approval request; an individual Deny removes a role's Self write (403, `canEdit.personal` false) and Inherit restores it.

**Web lint (`ess/leave/my-leave-page.tsx`):** the effect that moved the calendar to the company's year (when it differs from the browser's near New Year) called `setCursor` inside `useEffect`. It is now the same guarded update made while rendering (React's "adjusting state while rendering" pattern); it runs only while no month is chosen, so at most once. Deriving the month without state would loop (the year changes the request, which resets `today`), so the one-time latch is kept. No other change to the page.

**Inactive organisational placement — P0 defect found and fixed (decision 78-11).** Reproduced first: a user with an individual Allow of `employee:read` at a branch kept opening an exited employee of that branch after the branch was deactivated (200; expected 404). Fixed in the existing paths: `loadAccess` ignores an Allow whose legal entity or branch is not active now, and deactivating a legal entity or branch ends such rows in the same transaction through the §10 revalidation (end reason `revalidation`, audited, user told), so reactivation restores nothing. Tests: `user-permissions.int.test.ts` (branch and entity: 404 on the next request, row ended and audited, still 404 after reactivation; a status changed outside the services still fails closed), `org-structure-service.test.ts` (role-administration lock before the unit's row lock). Role assignments narrowed to a deactivated place are unchanged (pre-existing; todos).

**Employee-link trigger (decision 78-7) — review.** Verified by test and code reading:
- A Team or Self Allow cannot move to another employee: re-linking, unlinking and the foreign key's `ON DELETE SET NULL` (deleting the linked employee) are all refused while one is active, for the owner and the app role (`User_employee_link_has_team_or_self_override`, SQLSTATE 23514, with a DETAIL naming the fix). Test added for the delete path.
- No application path changes or clears a login's employee link (invite sets it at creation, an INSERT the trigger does not watch; sign-in, invite acceptance, password changes and disable change other columns; no route deletes an employee — termination keeps the record). The trigger fires only when `employeeId` actually changes (`WHEN OLD IS DISTINCT FROM NEW`), so the seed's re-assignment of the same employee and every other `User` update are unaffected.
- Safe procedure for a legitimate unlink or employee deletion: an administrator ends the user's Team/Self Allows first (User permissions drawer → Inherit or Reset, or access review → Revoke; audited, user told, history kept), then changes the link. Tested: after Inherit, the link changes.
- Errors: a future route that hit the trigger without ending the rows first would currently surface as a generic 500 (`INTERNAL`); that feature must map the named error to a 409 (todos).
- Maintenance and migrations: additive (one function, one trigger; no table, column, grant or `schema.prisma` change), rollback in the migration header. Tenant teardown and `migrate deploy` on a fresh database are exercised by every integration run. A data repair that re-links logins must end the overrides first or, as the owner, drop and re-create the trigger inside the same reviewed transaction.

**Verification status (2026-12-07, interrupted).** Commit states 1–5 of the proposed sequence (mobile/Personal & Contact; contract notice and official employment; own-record import; holiday CSV; leave page) were each built from HEAD in a scratch worktree (own install, no .env, local embedded PostgreSQL) and pass lint, unit tests, build and their integration subsets. On the active checkout: `npm run lint` passes (web included); the Spec 78, org-structure, mobile-number, profile-change and holidays-routes integration suites pass; `node scripts/verify-traceability.mjs` OK (225 rows · 41 Done · 22 Partial · 162 Not started). **Not completed:** the Spec 78 commit state, the full `npm run test:integration` and `npm run build` on the active checkout, and the performance A/B — from 12:59 another session began uncommitted Spec 49 (shifts/roster) changes in the active checkout, including edits to Spec 78 files (`schema.prisma`, `override-policy.ts`, `user-permissions.ts`, `roles.ts`, `tenant-scope.ts`, `packages/shared/src/index.ts`, `factories.ts`), so no result taken after that point is evidence for Spec 78 alone.

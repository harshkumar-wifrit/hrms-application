# Tenant consistency: shared initialisation and reconciliation (2026-12-09)

Status: implemented and verified locally against real Postgres. Not committed. Nothing applied to any existing company.
Scope: the "Implement Permanent Multi-Tenant System Consistency" request. Sections below follow its numbering.

## 1. Implementation architecture

- **One definition of standard system infrastructure**: `apps/api/src/modules/tenants/system-defaults.ts`.
  - `systemJobSchedules(tenantId, tz)`: all 11 job schedules.
  - `DEFAULT_DOCUMENT_TYPES` (already shared, `documents/document-type-defaults.ts`) and `ROLE_TEMPLATES` (already shared, `access/role-templates.ts`) are read, not copied.
  - `STARTER_POLICY_DRAFTS`: attendance rules, attendance period, regularization (drafts only).
  - `DEFAULT_RESIGNATION_CHAIN`: manager then HR acceptance (spec 47-3).
- **Plan, then apply.** `planSystemDefaults(db, tenantId)` reads a tenant and returns additions, preserved items and review items, writing nothing. `applySystemAdditions(tx, tenantId, additions, options)` writes a list of additions in the caller's transaction.
  - The planner only emits what is missing (by job type, document code, role code, policy type, scope). A second run therefore writes nothing.
  - `freshSystemAdditions(tenantId, tz)` is the full list for a new company. `createTenant` applies it inside its existing transaction. The owner creation is unchanged.
- **Reconciliation**: `apps/api/src/modules/tenants/system-reconcile.ts` (`reconcileTenant`). Dry run by default. Apply locks the tenant row, plans, applies, and writes one `tenant.reconcile` audit row in the same transaction. The actor is a platform administrator (`--operator`), never a company user.
- **CLI**: `npm run tenants:reconcile -- --tenant=<slug|id> [--apply --operator=<platform admin email>]`, implemented in `apps/api/src/scripts/reconcile-tenant.ts`. It requires a named tenant. There is no all-companies option.
- **Seed**: `prisma/seed.ts` now calls the same plan and apply after the seeded admin exists (section 10).

## 2. Files

Created:
- `apps/api/src/modules/tenants/system-defaults.ts`
- `apps/api/src/modules/tenants/system-reconcile.ts`
- `apps/api/src/scripts/reconcile-tenant.ts`
- `apps/api/src/integration/system-reconcile.int.test.ts` (12 tests)
- `prisma/migrations/20261215100000_schedule_timezone_sync/migration.sql`
- `context/tenant-consistency-progress.md` (this file)

Modified:
- `apps/api/src/modules/tenants/service.ts`: `createTenant` uses the shared definitions. The owner creation, the transaction, and the `tenant.create` audit are unchanged.
- `apps/api/src/lib/access/role-seed.ts`: adds `copyRoleTemplate` (one template to rows); `seedRoleTemplates` uses it.
- `apps/api/src/modules/attendance/process-days.ts`: missing-policy days are blocked, not fatal (section 12).
- `apps/api/src/modules/settings/company-service.ts`: timezone change moves inherited schedules (section 15).
- `apps/api/src/jobs/registry.ts`, `jobs/runner.ts`, `jobs/queue.ts`, `jobs/handlers.ts`: declared module per job; suspended or unsubscribed module skips the job (section 14).
- `prisma/seed.ts`: uses the shared definitions (section 10).
- `apps/api/src/modules/settings/company-service.test.ts`: mock and assertions for the timezone path.
- `apps/api/src/integration/organization-owner.int.test.ts`: starter-draft count now includes regularization.
- `apps/api/src/lib/access/role-seed.ts`: see above; `CLAUDE.md`: new section "Tenant system initialisation (every feature)".
- `package.json`: `tenants:reconcile` script.

Working-tree changes from Specs 52–56 were not reverted. `rbac.ts`, the attendance files, and the others were not touched by this work.

## 3. Shared initialisation

`createTenant` and the seed now call the same definitions as reconciliation. The only extra step in `createTenant` is the list of role templates, which it copies itself so it can hand the first admin the Super Admin role.

One behaviour change, deliberately small: the resignation chain's `createdBy` is now the tenant's first admin instead of the request's actor. The audit actor for starter drafts is the same as before.

## 4 to 7. Permission reconciliation, Super Admin, resignation chains, Study Palace grants

### What reconciliation changes automatically

Only missing items: a standard job schedule, a standard document type, a standard role a company does not have at all, a starter policy draft for a policy type with no version, the company resignation chain when there is none, and (for an existing company only) one catch-up attendance run.

### What it reports and never changes

- A standard grant a company's role does not hold. It may be an intentional removal, and the database cannot tell a removal from drift. Administrator decision.
- A grant at a different scope.
- A schedule that differs from the standard, or is disabled.
- A missing Organization Owner.
- Customised grants, custom roles, department and branch scopes, reporting-chain scopes, individual overrides, and resignation department chains: all preserved, listed as preserved.

### Super Admin `resignation:manage` (section 5)

Evidence:
- `apps/api/src/lib/access/role-templates.ts` gives `super_admin` `resignation:manage` at `all`. The git history shows it in the initial commit only, with no later change.
- Spec 47 (`context/features/phase-2/47-resignation.md`, Permissions) names the holders: `hr_admin` and `organization_admin` (all), `hr_executive` (department). Super Admin is not among them.
- The PRD §7 matrix has no resignation row. Super Admin's configuration cell is "G (All, roles included)", which is about configuration, not HR operations.
- `apps/api/src/test-support/fixtures/prd-matrix.fixture.ts` (spec 42 gate) lists `super_admin: "all"`. That fixture was written by the team from the template, not from the PRD, so it does not settle the question.
- None of Acme, SPH or Study holds the grant. Only tenants created later hold it.
- The Organization Owner receives `resignation:manage` through `OWNER_PERMISSIONS` regardless of the template, so the template affects delegated Super Admins only.

Decision needed (owner): (a) confirm that Super Admin should not hold `resignation:manage` by default, which means removing it from the template and from the fixture in one reviewed change; or (b) keep it, and then grant it to the three companies explicitly. I did not change the template or backfill any company, because the evidence conflicts and granting it merely because the template says so is what the request forbids.

### Duplicate resignation chains, Study Palace (section 6)

Finding: not a defect. Study has two active resignation versions with effective date 2026-12-03:
- the company default, version 2 (`departmentId` null), and
- the override for one department, version 1 (its own scope).

Scopes are versioned separately (migration `20261204120000_resignation_department_chains`, decision 47-7). The publish path retires only versions of the same scope and effective date or later. The resolver takes the department override when it is non-empty, else the company default.

Same-scope check: no company has two active rows for the same scope and date. Study's company-default history is v1 (effective 2000-01-01, active) and v2 (effective 2026-12-03, active), which is the expected history.

Hardening (not implemented): nothing in the database stops two active rows for one scope and date. Publish is serialised by an advisory lock, so the application cannot create one, but direct writes can. The Spec 51 QA fixture tenants do contain five or three active regularization rows each with the same date, from direct inserts. A partial unique index on `(tenantId, requestType, departmentId, effectiveFrom) WHERE status = 'active'` would close this. It needs the QA fixture data cleaned first, so I propose it as a separate migration. No chain was deleted or deactivated.

### Study Palace custom grants (section 7)

Preserved, and listed as preserved in the dry run: `hr_admin` `role:manage`, `role:assign`, `settings:manage`, `field:bank:read`; employee self-scope `field:bank:read`, `field:medical:read`, `field:statutory_id:read`; and the employee role's missing `document:upload` (reported for review, not restored).

HR Admin escalation review: `role-change-authority.int.test.ts` covers that an HR Admin cannot promote to, demote, invite or disable a Super Admin or the owner, cannot lift a login to Tenant Admin, cannot change their own main role, and cannot cross tenants. `organization-owner.int.test.ts` and `target-protection.int.test.ts` cover owner protection. I did not write a new escalation test for `role:manage` grants held by HR Admin; that remains an open item (see section 15 below).

## 8. Future provisioning

A new company gets the full list in one transaction. The dry run on a freshly provisioned company reports no additions and no reviews (integration test "a newly provisioned company is already complete").

## 9. Owner and delegated Super Admin

Nothing changed. `Tenant.ownerUserId` is not written by reconciliation; a company without an owner is reported. Test: "never changes the Organization Owner".

## 10. Seed consistency

The demo seed now applies the same plan (previously it created only four schedules and no drafts or chain). It does not reset or overwrite anything; re-running adds only what is missing. It was not run against the development database.

## 11. Attendance policy availability

Acme Textiles and SPH have no attendance rules or period drafts. Reconciliation adds one draft each of attendance rules, attendance period and regularization. Drafts are not published, are dated today in the company's timezone (as `createTenant` does), and do not touch any existing version. Study has attendance rules and period but no regularization, so it gets a regularization draft only.

## 12. Missing-policy failure isolation

`processDays` catches `POLICY_NOT_CONFIGURED` per employee-day, counts the day as blocked, keeps the first 50 with their reason, and continues. A blocked day writes nothing (its transaction rolls back). Any other error still stops the run. Finalisation already refuses a period with unprocessed days (`lock-service.ts`), so a blocked day still blocks finalisation. Test: "missing attendance policy blocks the affected days".

## 13. Background job initialisation

All 11 schedules are present in all three companies, one per type, no duplicates (verified in the local database). The shared list is the only source. Duplicate prevention is an application rule under the company row lock, because `JobSchedule` has no unique key on `(tenantId, type)`. A database unique index is a candidate once the existing data is confirmed clean (it is, for these three companies).

Notification timing is not overwritten (a differing schedule is reported and left as configured).

## 14. Module suspension

Finding (confirmed): the runner did not check module status for any job. Suspended attendance kept processing and sending notices.

Fix: a job may declare the module it serves (`module` in the registry). A tenant job whose module is suspended, expired or not subscribed is recorded as succeeded with the reason (`Skipped: ...`), not run, and not retried. Declared so far: the three attendance jobs (`attendance.process`, missing-punch notices, lock reminders).

Not yet declared, and therefore still run regardless of subscription: approvals SLA and delegation end, document expiry, employment events, notification digest, onboarding scan, and import staging purge. Location retention and staging purge are retention obligations and should stay unconditional. The others need a business decision about each. I did not guess.

## 15. Timezone synchronisation

Finding (confirmed): changing the company timezone did not move its job schedules, so nightly runs stayed on the old zone.

Fix: in the company update's transaction, schedules whose zone equalled the company's previous zone move to the new one. A schedule with its own zone is untouched. The runtime role could only read `JobSchedule`, so migration `20261215100000_schedule_timezone_sync` grants `UPDATE` on the `timezone` column only, with an RLS policy scoped to the caller's tenant. `cron`, `enabled`, `type` and `lastRunAt` remain out of reach of the runtime role.

Duplicate runs are prevented by the existing minute-keyed idempotency key and the `lastRunAt` guard. The three companies are all Asia/Kolkata, so nothing moves today.

## 16. Missed attendance processing

Confirmed gap: the scheduler looks back ten minutes, so a schedule created after 02:00 waits for the next night.

Smallest change: when reconciliation adds the attendance schedule to an existing company, it queues one catch-up run (the processor's default window: yesterday and the day before). The job key is per company, so a repeat reconcile does not queue another. The run is bounded to two days and idempotent (unchanged inputs write nothing; locked periods are not recalculated; incomplete shifts are not finalised).

Not changed: the scheduler's ten-minute lookback for other missed runs. A daily job missed during an outage still runs at its next slot, as before. Rewriting the scheduler was out of scope.

## 17. Dry-run report

Produced for the three companies (see the final report). No global apply was run. Nothing has been written to any existing company.

## 18. Future development convention

Added to `CLAUDE.md` (section "Tenant system initialisation") as a checklist for every new feature.

## 19. Testing

- `system-reconcile.int.test.ts`: 12 tests, all pass against real local Postgres.
- `organization-owner.int.test.ts`: one expectation updated. A new company now gets three starter drafts (regularization joins the two attendance drafts), so three `policy.draft_create` audits, not two. Passes.
- `company-service.test.ts`: two new timezone tests and one updated audit expectation. Passes.
- Full integration suite (`npm run test:integration`): 2572 passed, 34 todo, 1 failed (the organization-owner expectation above, since fixed; the file and the new file now pass, 60 of 60).
- Full unit suite (`apps/api`): 1849 passed, 1 failed. The failure is `ownership.test.ts`, "covers every permission key except personal self-service and the reserved keys". It is caused by the working tree's uncommitted Specs 52–56 change to `rbac.ts` (`OWNER_PERMISSIONS` now excludes `attendance:lock` and `attendance:read-location`, and `PERSONAL_SELF_SERVICE_PERMISSIONS` adds `attendance:regularize`). I did not touch `rbac.ts` or that test; its expectation needs updating by whoever owns Specs 52–56.
- `npm run lint` (type-check and ESLint, `apps/api`): passes.
- `npm run build` (`apps/api`): passes.
- Type-check of `prisma/seed.ts`: no errors in the changed lines.
- Dev database (`hrms_dev`): `20261215100000_schedule_timezone_sync` applied with `prisma migrate deploy`; it was the only pending migration.

## 20. Restrictions

Respected: no Neon connection; no database reset or destructive seed; no company business data copied; no ownership changed; no policy published; no location monitoring enabled; no commit, push or merge.

## Open items for the owner

1. Super Admin `resignation:manage`: confirm the default (section 5).
2. Study's HR Admin holds `role:manage` and `role:assign`. Confirm that is the intended delegation, and add a targeted escalation test for it.
3. Module-suspension mapping for the remaining scheduled jobs (section 14).
4. Hardening index for active chain versions, after cleaning Spec 51 QA fixture rows (section 6).
5. Apply the reconciliation to Acme, SPH and Study only after reviewing the dry-run report. Each is a separate explicit command.

---

# Role-wise parity audit (2026-12-09, second pass)

Local machine only. No company deleted, nothing reset or reseeded, no Neon, nothing applied by reconciliation, nothing committed.

## Method

- Read-only grant audit of every company's system roles against `role-templates.ts` (`platform` connection, read-only transaction).
- Origin of each difference from `AuditLog` (`role.update_grants`) and from the migrations that backfill grants.
- Reconciliation dry run for Study, Acme Textiles and SPH (`npm run tenants:reconcile -- --tenant=<slug>`, no `--apply`).
- Live API check: a real signed session for each active user of Study and Acme, GET-only calls to the running local API. SPH has no active user (its owner is still invited). No browser automation was available in this session.

## Differences and their origin

| Company | Role | Difference | Origin |
|---|---|---|---|
| Acme, SPH, Study | super_admin | lacks `resignation:manage` | Spec 47 backfill (`resignation` migration) gave it to hr_admin, organization_admin, hr_executive only, as spec 47 says; the template also lists super_admin. Template/spec conflict, owner decision (open item 1). Companies created after the template change (the 21 QA companies) hold it. |
| Acme | hr_admin | `attendance:regularize` at `all`; extra `attendance:read-locked` | Manual role edit, 2026-12-09 02:27, by a delegated Super Admin of Acme (audit `role.update_grants`). Customisation. |
| Study | hr_admin | extra `role:manage`, `role:assign`, `settings:manage`, `field:bank:read` | Manual role edits 2026-12-02/03 (audited). Customisation. |
| Study | employee | lacks `document:upload` (self); extra `field:bank/medical/statutory_id:read` (self) | Manual role edits 2026-12-05 by Study's HR Admin; `document:upload` removed in the same edit that set `employee:read-personal`. Intentional removal, not restored. |
| QA companies | — | none against the templates | Created 2026-12-08; three deny `attendance:check-in` individual overrides (test fixtures for "web punch off"). |
| All | modules | Spec 51 QA F companies have attendance expired/suspended | Fixture by design. |
| Acme, SPH | policies | no attendance rules, period or regularization policy | Missing configuration; reconciliation would add drafts only. |

## Defects found and fixed

1. **Own attendance history was refused to roles without `attendance:read`** (Payroll Admin since the Spec 52–56 change moved it to `attendance:read-locked`; Finance Executive, Recruiter, IT/Asset Manager always). `/api/attendance/me/days`, `/me/error-reports` and `/days/:id` (own day) now accept `attendance:read` or `attendance:check-in`; the list and detail still only return the caller's own employee. Nav "Attendance history" and `/ess/attendance` follow.
2. **Role editor accepted a wider scope for personal self-service keys** (how Acme's `attendance:regularize` became `all`). `updateRoleGrants` now refuses any scope but `self` for `attendance:check-in`, `attendance:regularize`, `leave:apply`, `resignation:submit`, as individual overrides already did. Existing grants are not changed. The wider grant gave no extra authority: the submit body is a strict schema (an `employeeId` is a 400), the request is always the caller's own employee, and withdraw checks ownership (integration test).
3. **Register filter choices came only from already-processed days**, so a company with nothing processed had empty dropdowns. They now come from master data (employees as of the range end, plus historical placements); company-wide readers get every active entity and branch and every department.
4. **Filter-option failures were silent** and **the employee picker was not searchable**: the register shows the error and has a name/code search.
5. **No live view for HR**: `GET /api/attendance/live` (`attendance:read`) and a "Today (live)" register tab show today's raw punches per reachable employee, always marked provisional, never written to `AttendanceDay`, no status evaluated.
6. **Employee history calendar** labelled every unprocessed date "Not processed": it now says Before joining, Upcoming, Today · provisional (with the live reading when web punch is available) or Not processed yet, using the company's time zone from the API.

## Settings and Company Notifications

`/settings/notifications` and `GET/PUT /api/settings/notification-settings` need `settings:manage`. By template only Super Admin holds it (and the Organization Owner); `organization_admin` is explicitly excluded in the template comment; HR Admin does not have it. That is consistent across companies. Study's HR Admin has it only through its audited customisation. Not copied anywhere. Whether HR Admin should manage company notification settings is a business decision (PRD §7 "G (HR policies)" does not settle it).

## Remaining decisions

1. Super Admin `resignation:manage` (template vs spec 47).
2. Owner `attendance:lock` / `attendance:read-location` (OWN-10 vs implementation; `ownership.test.ts` fails on purpose).
3. Delegated Super Admin has no `attendance:approve` (punch review) or `attendance:lock`; the owner and HR Admin do.
4. Auditor holds no self-service keys, so an Auditor-only employee has no My Attendance.
5. HR Admin and Company Notifications (`settings:manage`).
6. Acme HR Admin `attendance:regularize` at `all`: harmless, now unrepeatable; narrowing it to `self` is the company's call.
7. Study employee `document:upload`: intentionally removed; restore only if Study asks.
8. Apply reconciliation (policy drafts only) to Study, Acme, SPH: one explicit command each.

## Attendance verification pass (2026-12-09, third session)

- **Nothing applied to any company.** No `tenants:reconcile --apply`, no policy published, no permission or grant changed in Acme, SPH or Study. The regularization chain, system defaults and reconciliation code are unchanged in this pass.
- **Shared definitions only.** The short-hours rule (`modules/attendance/short-hours.ts`) and the self-history guard (`routes.ts`, `openapi.ts`) are single definitions used by every reader. No company-specific values were copied.
- **Permission change (SELF-1 in `decisions-made.md`):** `/me` and `/me/eligibility` now use the same read-or-check-in guard as `/me/days`, for every tenant. This is a code change, not a grant change: no template and no company grant was edited, so reconciliation has nothing to report for it.
- **Owner authority:** unchanged (R-OWN-1). Reconciliation still never changes the owner.
- **Tests:** the spec 42 route-case fixture for `/me` and `/me/eligibility` was updated to the enforced guard (`route-cases.ts`).

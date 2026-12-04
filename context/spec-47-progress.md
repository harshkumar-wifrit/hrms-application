# Spec 47 — Resignation workflow and notice calculation

Status: implementation in progress, not formally accepted. No commit, push, deployment, Neon change, persistent database migration, or real SMTP send was made in this pass.

## Implemented locally

- Registered `notice_period` in the existing policy engine with company, legal entity, and branch scope; separate probation and confirmed durations; days or calendar months; an explicitly unconfigured default.
- Added a date-only notice calculator, policy version attribution, override precedence, tenant-local submission day, and shortfall calculation.
- Added a nullable employee contract override in the Job tab, with a scoped API and audit history.
- Added `Resignation` with a partial unique index for one open request per employee; its migration includes RLS, role-grant backfill, and a default manager → HR Admin chain only for tenants without a resignation chain.
- Added employee preview, submission, history, resubmission, and withdrawal routes and `/ess/resignation`. Approval participants can read the complete resignation in the Requests view through a scoped detail route.
- Registered resignation as an approval source. The existing engine records chain snapshots, decisions, delegation, escalation, rejection, send-back, withdrawal, notifications, and audit. Resignation chains require an unconditional final HR Admin step.
- Added HR acceptance preparation (including an eligible HR delegate), `/core-hr/exits`, and future exit scheduling through Spec 35's employment-history service. The exit writer applies locked-period checks and the existing due-events job applies the event on its effective day.
- Added NT-21 for HR and manager recipients. A manager already notified as the first approver receives only NT-01.
- Added `resignation:submit` and `resignation:manage` to role templates and the additive backfill. The manager template receives no HR management grant.
- Registered the new routes and record type in OpenAPI, audit, and tenant-isolation coverage.

## Open decisions and limitations

- G-08: whether probation persists after its expected end date until explicit confirmation. Current notice selection uses `probationEndDate >= submission day`, matching the date stored by Spec 46; owner decision remains open.
- G-37: retraction after acceptance is refused. A separate product decision is needed before implementing it.
- Group policy scope has no employee-group model and is not offered for notice periods.
- Exit clearance and access revocation belong to later specifications. Payroll buyout settlement is not calculated.
- The migration is prepared but has not been applied to persistent `hrms_dev`.
- An isolated browser test environment was prepared with a fresh disposable PostgreSQL database, the additive migration, demo seed users, log-only email, and separate API/web ports. The native browser control stopped before navigation because it could not determine the Chrome window URL with enough confidence to enforce policy. No authenticated employee, manager, HR, desktop/mobile, theme, or keyboard browser check was completed. Final acceptance remains pending.

## Test and build record

- Focused notice-policy and calculator tests: passed.
- API unit suite: 103 files, 1,527 tests passed.
- Web unit suite: 17 files, 184 tests passed.
- Post-change focused resignation integration suite: 1 file, 6 tests passed against a fresh disposable PostgreSQL database. The setup applied all migrations including `20261203140000_resignation_workflow`.
- Post-change full isolated PostgreSQL integration suite: 40 files, 1,629 tests passed and 34 existing todos using the repository's two-worker setting.
- ENOMEM investigation: the machine reported 15.34 GB total and about 1.9 GB free initially. A sandboxed `embedded-postgres` constructor failed at Windows `uv_os_get_passwd`, even on a fresh data directory and port. Running the same focused test outside the sandbox started PostgreSQL and passed. A one-worker full attempt then lost two Vitest workers after 38 files and was not counted as a pass; the normal two-worker rerun passed all 40 files. Existing PostgreSQL services were left running. The disposable test services and directories were removed after verification.
- Migration review: changes are additive; `Employee.noticePeriodOverride` is nullable; `Resignation` has tenant/employee foreign keys, positive notice and nonnegative shortfall checks, source/version consistency, a partial unique index for open requests, lookup indexes, forced RLS, system-role grant backfill, and a default chain insert only for tenants without one. The approval-request and exit-event IDs are unique references without database foreign keys; application service transactions own those links.
- API lint and build, web lint, web TypeScript, Prisma validation: passed. Web production build passed outside the filesystem sandbox, including both new routes.

## Execution record — 2026-12-04 (local, not accepted)

- **Migration applied to local `hrms_dev` (127.0.0.1:54328)** with `prisma migrate deploy` after a verified custom-format backup (`C:\Users\hkhar\OFFICE\hrms-db-backups\hrms_dev-pre-20261203140000-20261204-001659.dump`, `pg_restore --list` readable). Before: 34/34 applied; after: 35/35, none failed. Row counts for every existing table unchanged. New: `Resignation` (RLS enabled and forced), `Employee.noticePeriodOverride`, 3 default `resignation` chains (one per tenant, v1), 45 role grants (15 × 3 tenants). Existing `profile_change` chain untouched.
- Login HTTP 500 (missing column) is resolved: all four demo roles sign in, `/me`, refresh, logout, and 401 after logout.
- **Fix:** `/api/auth/login` and `/api/auth/mfa/verify` now build the sign-in summary before writing auth cookies, so a summary failure cannot leave a live session behind an error. Regression test: `apps/api/src/integration/sign-in-summary.int.test.ts` (fails on the old ordering, passes on the fix).
- Integrity audit (no migration added): approval and exit-event writes are atomic in one transaction; `ApprovalRequest` (closed) and `EmploymentEvent` are trigger-protected against change and delete for runtime roles; no application path deletes them. The two reference columns have no foreign keys, so a dangling reference would be possible only via owner-level operations. Adding FKs needs a separate migration authorization.
- Traceability: ONB-006 and NT-21 changed from a non-standard status to Partial; totals corrected to 41 Done · 21 Partial · 163 Not started (225 IDs). `verify-traceability.mjs` passes.
- Verification run: API unit 1,527 passed (103 files); integration 1,631 passed, 34 todo (41 files, disposable embedded DB); web unit 187 passed (17 files); API and web `tsc --noEmit` pass; `prisma validate` passes; API lint passes.
- **Open:** web ESLint reports one error (`react-hooks/set-state-in-effect`, `apps/web/src/app/(dashboard)/requests/requests-page.tsx:52`), so `npm run lint` fails. Not fixed here.
- **Not verified:** browser pass. The web server on port 3000 is a `next start` process whose `.next` build does not hydrate, so no sign-in form works; rebuilding would overwrite the running build. Production web build not run for the same reason.
- Not accepted: owner decisions G-08 and G-37 remain open; Spec 47 stays In Progress.

## Verification run — 2026-12-04 (disposable local environment, not accepted)

- Environment: disposable embedded Postgres 18 (127.0.0.1:54340, `hrms_f47`, all 36 migrations, Acme seed), API on :4140 (`EMAIL_PROVIDER=log`, no worker), `next dev` on :3140 with its own dist dir; all removed afterwards. `hrms_dev` (54328) was only read (no F47 rows, 35 migrations, no notice policy).
- Fixtures via the API: notice policy v1 (probation 15 days, confirmed 60 days, company-wide), 11 synthetic employees under Rahul, logins invited by Priya. Two direct fixture writes: invited users given a password/active status (the log provider never shows invite tokens) and one `probationEndDate` (only settable through a Spec 46 joining).
- API scenario run: 89 checks (calculation cases A–D, override precedence/removal, validation, duplicates, manager/HR routing, HR visibility before/after manager approval, acceptance, buyout, waiver, rejection, send-back, withdrawal, races, self-approval, scheduled exit at controlled dates, idempotent re-apply, as-of reads). Browser walkthrough (Playwright, Chromium): employee → manager → HR → employee, keyboard submit/withdraw, 390px light/dark.
- HR "notification but nothing waiting" finding: routing is correct (HR's step is `waiting` until the manager approves, then pending on HR with NT-01). The defect was the destination: every approval notice links to `/requests/<id>`, which had no route (404), and `/requests?requestId=` dropped a request not in the current tab.
- Fixed (minimum changes, regression tests in `resignation.int.test.ts`):
  1. `apps/web/.../requests/[id]/page.tsx` redirects to `/requests?requestId=`; `requests-page.tsx` keeps a linked request open (read-only unless actionable) when it is not in the tab's list.
  2. `prepareAcceptance` recalculates `shortfallDays` from the agreed day (spec testing 4) and audits the change.
  3. `submit` refuses a new resignation while an exit is scheduled (it could never be accepted); `/ess/resignation` hides the form while an accepted last day is ahead.
  4. NT-21-WITHDRAWN moved to the `onWithdrawn` handler, so a withdrawal from the Requests screen notifies manager/HR too.
- Gates: API unit 1,527 · web unit 187 · integration 40/41 files 1,623 passed + 34 todo (one worker crashed natively on `audit-v2.int.test.ts` under load; rerun alone 27/27) · API/web tsc, API lint, web ESLint (src), Prisma validate, traceability, web production build (separate dist dir) pass.
- Open for the owner: G-08, G-37; month-end notice arithmetic (31 Jan + 1 month → 27 Feb); exit status applies on the last working day itself (as spec 47 testing 5 states); HR deciding waiver/buyout when the employee asked for none; a sole HR Admin cannot resign (DEC-3 refusal); Exits filters take raw IDs.

## Department-specific resignation approval — 2026-12-04 (implemented and locally verified; not committed, not accepted)

- Company default + optional department overrides on the existing engine, chain endpoints and Approval chains screen (decisions 47-7, 47-8, 47-9). No new endpoint (documented operations still 205). Department head is set through the existing department create/edit endpoints and dialog.
- Migration `20261204120000_resignation_department_chains`: tested on a fresh throwaway database and as an upgrade over the previous schema with existing chains (all kept, all became company defaults), with constraint, trigger and RLS checks (20/20). Drift check: no ApprovalChain/Department drift; the only drift is the pre-existing spec 46 GIN index `Task_ownerUserIds_idx`, which the schema cannot express. **Not applied to `hrms_dev` or Neon.**
- Gates: API unit 1,527 · web unit 196 · integration 43/43 files, 1,652 passed + 34 todo (one native worker crash on `rls.int.test.ts` in the full run; rerun alone 32/32) · new `resignation-department-chains.int.test.ts` 14/14 · API/web tsc, source lint, Prisma validate, traceability, API and web production builds pass. Browser walkthrough (Playwright, isolated stack): 37/37.
- **Action needed:** the running `tsx watch` API on :4000 now loads this code while `hrms_dev` lacks the column, so approval-chain reads there fail until the migration is applied (needs owner authorization and a backup).

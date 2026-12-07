# Progress log

Newest first. Each entry records what was done, the evidence, and what was not done.

## 26 Nov 2026 (Spec 40 implementation increment)

### Implemented in the worktree (not committed)

- Added `/requests` with Waiting on me / My requests, approval detail and history, approve/reject/send back/withdraw actions, profile-change submission/resubmission, and a direct phone edit. Added the `/ess` Waiting on others card, persistent navigation link and pending-count badge; approval status badges use one shared icon/color treatment.
- Added self-service phone API validation, duplicate detection/acknowledgement and audit; added bulk approve service/API, restricted to request types explicitly registered as low risk, with all-or-nothing transaction semantics. No production request type is currently low risk, as required for bank and statutory changes.
- Completed profile-change wiring to the engine and migration. Bank changes create an encrypted `BankAccount.status = pending`; final approval swaps the active account, while reject/withdraw terminally marks the pending proposal and leaves the active account untouched. Registered `ProfileChange` in tenant scope, RLS integration table list, audit record-name lookup and OpenAPI. Regenerated the Prisma client.
- Added `apps/api/src/integration/profile-change.int.test.ts` for pending/approved/rejected bank changes, duplicate phone acknowledgement/audit, low-risk-only bulk approval, notification, masking, send back/resubmit and withdrawal. Its five cases passed against isolated PostgreSQL.
- Added `context/execution/spec-40-field-policy.md`; only phone is directly editable. Bank, name, statutory IDs and address require approval. Other fields remain unavailable pending owner policy confirmation. `UF-O` remains deferred per the P0/P1 matrix.
- Updated Spec 40 work status and traceability rows as Partial; no completion claim.

### Verification

- `npm run test`: passed, API 83 files / 1303 tests and web 13 files / 131 tests. An earlier concurrent run had a transient Windows Vitest worker exit; the sequential rerun passed.
- `npm run lint`: passed for API, web and shared, including the new integration-test TypeScript. `npm run build --workspace=apps/api`: passed.
- `npx prisma validate`: passed. `prisma generate`: passed.
- The `uv_os_get_passwd` error was caused by Windows user lookup under the command sandbox; the same Node call succeeded outside it. The integration suite then exposed a non-immutable expression in the ProfileChange unique index. Replaced that expression with `NULLS NOT DISTINCT` (PostgreSQL 15+), preserved the failed disposable database directory, and applied the corrected migration to a fresh isolated database.
- The affected isolation and Spec 40 integration files passed: 3 files / 401 tests. The full embedded-Postgres suite passed: 24 files / 1,065 tests, with 31 existing todo cases. After adding more Spec 40 assertions, its focused file passed 5/5. This verifies migration application and the bank approval, rejection, phone duplicate, low-risk bulk, send back/resubmit and withdrawal workflows. No existing development or production database was migrated.
- The complete `npm run build` passed with network access for the existing Geist font (Prisma generation, shared, web and API). No font or design-system asset was changed.
- Browser walkthrough and visual/390px/keyboard checks not performed. Spec 39 implementation is present and its snapshot integration test plus Settings link are committed in `f3b6f47`, but its browser acceptance remains unverified.

### Remaining Spec 40 work

- Complete browser walkthrough, mobile and keyboard review. The local web and API services were not running during this work, so no browser acceptance is claimed.
- Obtain owner confirmation for the remaining field policy before release. DEC-3 was approved as HR Admin only and verified in routing.

## 26 Nov 2026 (follow-up verification attempt)

- Read the complete Spec 39/40 handoff and Spec 40 acceptance requirements. Added `spec-40-acceptance-checklist.md` to distinguish automated evidence from browser acceptance and list the exact remaining field-policy decisions.
- The computer-use browser host reports `The browser access host is unavailable`; no browser session can be created, so no live UI acceptance is claimed.
- Confirmed `npm run db:local -- status` under the approved out-of-sandbox command: the dedicated local database is running at `127.0.0.1:54328` in `apps/api/.dev-db` (Postgres 18.4). Did not reset it or display `.env` values.
- Attempted safe Spec 41 isolation with `git worktree add -b feature/41-bulk-import-export .worktrees/spec41 HEAD`. Git could not create the branch lock file under `.git/refs/heads` (`Permission denied`), so no branch or worktree was created. Current Spec 40 and Wave 0 work remains intact; Spec 41 implementation has not started.
- Next: retry browser acceptance when the browser host is available; continue Spec 40 automated/integration review in this worktree unless safe branch isolation becomes available. Do not mark Spec 39/40 complete.

## 23 Nov 2026 (Sprint 1, day 1)

### Completed and verified

- Integration suite run against the isolated embedded test database (npm run test:integration, apps/api): 22 of 22 files passed; 1,015 tests passed, 31 marked todo; exit 0. Duration 120 s. Log: scratchpad integration-run2.log. The run also printed a warning that two Vite servers did not exit (B-09).
- Full build (npm run build): exit 0. Prisma client generated; shared package typechecks; Next.js build compiles and generates 23 routes; API build compiles. Route list confirms /dev/kitchen-sink is prerendered into the production bundle (returns 404 at runtime when NODE_ENV=production).
- PRD comparison: the requirement identifiers in context/prd/hrms-prd.md and the PRD supplied on 23 Nov match. Only formatting differs (AU-01 versus AU01, UF-K versus UFK). Distinctive phrases match; a full text diff was not run.

### Code changes made (uncommitted, on branch harsh, alongside the existing Spec 39 change)

1. prisma/seed.ts: demo tenant and demo users are created only when the platform database host is localhost, 127.0.0.1 or ::1, or when SEED_DEMO_DATA=true. Otherwise the seed creates only the platform admin and the module catalogue. Reviewed by reading; not executed (executing would write to the local development database).
2. package.json: added db:migrate:deploy (prisma migrate deploy). Verified: package.json parses.
3. .github/workflows/ci.yml: new. Two jobs: quality (lint, unit tests, build) and integration (embedded Postgres). YAML parses. Not yet executed on GitHub.

### Corrections to earlier findings

- Security-settings authorisation (earlier review, item "Security tab shows an error to users without settings:manage"): not reproduced. The Settings page passes canManageCompany (settings:manage) to SecurityTab, and SecurityTab renders the policy card, which is the only part that fetches /api/settings/security-policy, only when canManagePolicy is true. Own devices and password are shown to everyone, as intended. No change made. Item W0-4 in development-roadmap.md (copied from the earlier roadmap) lists this as a defect; that entry is withdrawn by this log. The other W0-4 items (lockout counter on proof failures, the audit.ts header, the tenants/service.ts comment) still stand and are not yet fixed.
- Earlier statement that specs 22 to 38 are merged: correct for origin/main; the local main branch is three commits behind origin/main, so a plain local checkout of main will not show them. Not changed.
- Earlier statement that the integration suites were not run: now run; results above.

### Not done in Sprint 1 day 1, and why

- Secrets length enforcement (B-05): the local .env secrets are 27 and 28 characters. A minimum-length check would stop the application starting until the secrets are rotated. Blocked on owner rotation.
- Production virus scanner (B-01), S3 provisioning (B-04), SMTP (B-03), hosting (B-02), shared rate-limit store (B-06), backup procedure (B-07): need owner decisions. See blocker-and-risk-register.md.
- Biometric, approval fallback, leave ledger, employee assignment: need owner decisions. See decision-proposals.md.
- Git: nothing committed, pushed, merged, pulled or reset. Spec 39 uncommitted change on harsh is untouched.

### Test-status accuracy notes

- "Tests exist" is not the same as "tests passed". Only the runs listed above count.
- The matrix's COMPLETE rows for tenant isolation (§13-SEC-10, §11-40, §17-HR-4) now have one passing integration run behind them (above). Other COMPLETE rows still rely on unit or integration tests that have not been run in this log.

## Next actions (Sprint 1, remaining)

1. Owner decisions: B-01, B-02, B-03, B-04, B-06, B-07 (blocker register).
2. Fix the hanging Vite servers after the integration run (B-09).
3. Confirm the CI workflow on a feature branch once authorised to push.
4. Record Sprint 1 velocity; re-estimate Sprint 2.

## 2026-12-07 — Spec 49 shift master and roster (local, uncommitted)

- Implemented ATT-003 locally: shifts with effective-dated versions, rotations, defaults, assignments, bulk (filter / CSV), one-day changes, branch timezones, `scheduleFor`; `/attendance/settings` → Shifts and `/attendance/roster`.
- Runs on this machine (local PostgreSQL only, never Neon): API unit 1710/1710, web unit 242/242, integration 52 files incl. `shift-roster.int.test.ts` (28/28) and the AC-01 sweep over every new route, lint clean, build green, scripted browser walkthrough at 1366 px and 390 px.
- Not accepted: owner sign-off, Neon run and CI pending; dependencies 50, 53 and 56 not built. Evidence: `context/spec-49-progress.md`.

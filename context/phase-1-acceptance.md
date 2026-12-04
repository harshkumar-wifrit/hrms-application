# Phase 1 acceptance: data and import (Spec 42 §6)

**Date:** 2026-12-01
**Result:** 8 of 8 steps passed (1 test file, 8 tests, 0 failures) on the final run.
**Test:** `apps/api/src/integration/phase1-acceptance.int.test.ts` (repeatable; every run uses a fresh tenant)

This file records only what actually ran. Section 4 lists what was not done.

## 1. Environment

- Local, non-git copy of the monorepo at `hrms-phase1-verification` on Windows 11. Node.js, Vitest 5.0.3, vite 8.4.0 (another process reinstalled vite into this copy's `node_modules` during the session; the first attempt failed with `Cannot find package 'vite'` before any test ran).
- Database: embedded Postgres 18 (`embedded-postgres`) on `localhost:54342`, data directory `apps/api/.test-db-acceptance`. It was created for this run and is separate from `.dev-db`, `.test-db` and the `.test-db-spec41-*` directories. No Neon database, development database or production system was used.
- The app ran in process (`startTestServer()`: the real Express app on an ephemeral port, called over HTTP with real access-token cookies). `MFA_ENFORCEMENT=off`, as in every integration run (`setup-env.ts`).
- This copy has no `.env`. `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `FIELD_ENCRYPTION_KEYS` (`v1:<random 32 bytes>`) and `FIELD_HASH_KEY` were random throwaway values generated for each run and passed as environment variables. `WEB_ORIGIN=http://localhost:3000`. Nothing was written to disk.
- All data is synthetic: "Synthetic Person NNNN", `@acceptance.example.test` emails, `70000NNNNN` phones and PANs `ZZACC0001Z` to `ZZACC0020Z`. No real people or real PANs.

## 2. Command

From `apps/api`, with the five throwaway variables above exported:

```
TEST_DB_PORT=54342 TEST_DB_DIR=.test-db-acceptance npx vitest run --config vitest.integration.config.ts src/integration/phase1-acceptance.int.test.ts --silent=false --reporter=verbose
```

(`--silent=false --reporter=verbose` only prints the `PHASE1_ACCEPTANCE_EVIDENCE` summary and the time for each test; the same command without them also passed: 8/8.) Final run: Vitest duration 34.18 s, about 40 s wall clock including startup. `npx tsc --noEmit` and `npx eslint` on the new file both passed.

Runs during this session:
1. Failed at startup: vite was missing from `node_modules`.
2. Failed at env validation: this copy has no `.env`.
3. 7 of 8 failed. The test expected `item.legalEntityId` on the create-branch response, but the API returns `item.legalEntity.id` (`BranchItem`). This was a mistake in the test, not a product defect. The later steps failed only because step 1 had failed.
4. and 5. All 8 passed (runs 4 and 5 are the same test, so it repeats).

## 3. Steps, PRD criteria and results (final run)

All actions go through the API as an HR Admin (`hr_admin` template), except the role assignment, which is done by a Super Admin because `role:assign` belongs to that role. "Owner DB" means the check read Postgres directly as the owner role.

| # | Step | PRD criterion it proves | Actual result | Time |
|---|---|---|---|---|
| 1 | Create 2 legal entities, 3 branches (Alpha and Beta under North, Gamma under South), 3 departments and 3 designations through `POST /api/core-hr/legal-entities`, `/branches`, `/departments`, `/designations` | Phase 1 deliverable "Organization setup"; PRD go-live path (define entities and branches) | All 11 created (201), and each branch is linked to the right entity | 640 ms |
| 2 | Download both templates (`GET /api/core-hr/imports/templates/{employees,employment_history}`), take the columns from the template, and build the CSV | PLT-009 (templates) | Header is exactly `code,name,email,phone,joinedAt,department,designation,legalEntity,branch,costCentre,managerCode,status,pan`. The template lists the tenant's branches. CSV: 314 data rows (300 valid + 14 deliberately bad), 65,562 bytes, PANs on 20 valid rows. Valid rows are written in reverse, so reports come before their managers. 299 of the 300 have a manager (a fan-out-of-4 hierarchy under PA-0001) | 257 ms |
| 3 | Upload (`POST /api/core-hr/imports`), preview (`GET …/:id/preview`), then try an all-or-nothing commit | **AC-08**; PLT-009 (validation preview); HRO-005 (preview and cancel before confirmation); PRD §6.1 exception "a partially failed import commits nothing unless the admin chooses partial import"; EMP-006 (duplicate email in the file) | Preview: total 314, valid 300, invalid 14, 16 issues. The rows flagged are exactly the 14 planted rows, each with the expected column and reason: 22 missing name; 43 impossible date `2023-02-30`; 64 unknown branch; 85 branch not under its entity; 106/127 duplicate code in the file; 148/169 duplicate email; 190/211 manager cycle; 232 unknown manager; 253 malformed PAN; 274 unknown legal entity; 295 unknown department. Upload and preview created 0 employees. All-or-nothing commit returned **409** and created 0 employees. No PAN appears in the preview response | upload 284 ms, preview 171 ms |
| 4 | Commit in partial mode (`POST …/:id/commit {mode:"partial"}`), then compare `GET …/results`, `…/reconciliation.csv` and `…/errors.csv` with the owner DB | PLT-009 (downloadable error file); PRD §6.1 "every skipped row is listed with a reason"; R-06 mitigation (reconciliation); EMP-007 (hierarchy imported) | importedRows **300**, skippedRows **14**. Owner DB: exactly 300 new employees in the tenant; North 200 / South 100; Alpha 100 / Beta 100 / Gamma 100; 299 with a manager (PA-0300 reports to PA-0075, as in the file); 300 join events; 20 PAN records stored encrypted; 0 `BAD-*` rows created. Reconciliation CSV summary is `status=committed; mode=partial; rows=314; imported=300; skipped=14`, it has 300 `created` lines with the 300 expected codes, its skipped rows are the 14 planted ones, and its null counts are right. Error CSV covers the same 14 rows, includes the original values (for example "Atlantis Branch") and has no `pan` column. No PAN in the results, reconciliation or error output | commit **9,338 ms**; DB check 40 ms |
| 5 | Import employment history (44 rows: 20 promotions on 2025-04-01, 10 Alpha to Beta transfers on 2025-07-01, 7 North/Alpha to South/Gamma transfers on 2025-09-01, 5 manager changes on 2025-10-01, and 2 planted bad rows), preview, commit in partial mode, then query as of dates before and after each change | Phase 1 completion criterion **"Employees imported with history"**; EMP-002 (effective-dated joins, transfers, promotions, manager changes); EMP-007; PLT-009 | Preview: 42 valid, 2 invalid (unknown employee `PA-9999`; an event before the joining date). Commit: 42 imported, 2 skipped, and 42 non-join events in the owner DB. As-of, single employee (`GET /employees/:id/as-of`): PA-0101 is Associate on 2025-03-31 and Senior Associate on 2025-04-01; PA-0151 is in North on 2025-08-31 and South/Gamma on 2025-09-01; PA-0200's manager is Person 0050 on 2025-09-30 and Person 0003 on 2025-10-01. As-of directory report (`GET /employees?asOf=…&legalEntityId=South`): South headcount is **100** on 2025-08-31 and **107** on 2025-09-01. Today's record shows the promotion | upload 43 ms, preview 163 ms, commit 938 ms, as-of queries 813 ms |
| 6 | Create a user with no role, assign `hr_executive` limited to the South entity (`POST /api/settings/users/:id/roles` with `scopeEntityId`), then list and open employees as that user | **PLT-004** (data scopes: entity); **AC-01** (no data outside the user's scope); tenant rule "another record returns 404, never 403" | Before the assignment: directory returns 403. After it (on the next request): the directory total is **107**, which equals the 107 South employees in the owner DB, and every listed employee is in South. A North employee returns **404**, and their as-of record also returns **404**. A South employee returns 200 | assign 137 ms, directory 67 ms |
| 7 | Read `employee_id_format`, create a draft for today (2026-12-01) and publish it (`POST /api/settings/policies/employee_id_format/drafts`, `POST …/versions/:id/publish`) | **PLT-007** (versioned, effective-dated policy); **HRO-002** (policy screens API: versions and current) | Before: no current version. After: version 1 is `active` and in force from 2026-12-01, `type.current.id` is the published version, and the summary reads "Codes look like SYN-01001" | draft 48 ms, publish 64 ms |
| 8 | Check the tenant's audit log in the owner DB | **PLT-006** (actor, action, object, old and new values); **AC-02** (role, policy and statutory changes audited); Spec 41 "one audit entry per batch"; PRD §13 privacy | 380 rows in the tenant. Each of the 2 batches has 1 `employee.import.upload` and 1 `employee.import.commit`, by the HR user. The employee commit diff shows imported 300, skipped 14, mode partial; the history commit diff shows 42 and 2. There are 300 `employee.create` rows marked `source=import` and 42 `employee.event` rows, all by the HR user. There is 1 `user_role.assign` by the Super Admin, naming the user and with a reason, and 1 `policy.publish` by the HR user. There are also 20 `statutory_id.create` rows. No audit row for these batches belongs to another tenant. **None of the 20 PANs, and neither the malformed `NOT-A-PAN` nor its normalised form, appears in any audit diff or reason** | 21 ms |

## 4. Update after the Spec 41 job work (2026-12-01, later the same day)

The employee and history commits now run as the `core-hr.import.commit` job (Spec 41 increment 6): confirm returns 202 `committing`, the job commits in one transaction with an 8-minute limit (the job's limit is 10 min), retries with backoff, and a terminal failure marks the batch `failed`, commits nothing and sends NT-24 to the uploader. This acceptance test was adapted minimally (confirm → run the job → read results; every assertion kept) and **passed again on the job-backed commit**. The full integration suite run for the gate is recorded in `context/spec-42-progress.md`.

## 5. Browser acceptance (local, 2026-12-01)

Environment: the verification copy served locally — web `next dev` on **http://localhost:3200**, API on :4200, worker running, its own dev database on 127.0.0.1:54338 seeded with the demo tenant (`MFA_ENFORCEMENT=off` for the walkthrough). Driver: headless Google Chrome over the DevTools protocol (no new dependency; script kept in the session scratchpad). Screenshots: 16 PNGs (desktop 1440×900 and 390×844).

| Check | Result |
|---|---|
| Login 390 px: no horizontal scroll | PASS |
| Wrong password: "Invalid email or password", stays on /login | PASS |
| Keyboard sign-in: tab order email → "Forgot password?" → password; Enter submits; lands on /dashboard | PASS |
| Spec 39 approval chains `/settings/approvals`: desktop + 390 render, no horizontal scroll | PASS |
| Spec 41 import `/core-hr/import`: desktop + 390 render, no horizontal scroll | PASS |
| Spec 41 employees directory + export `/core-hr/employees`: desktop + 390, no horizontal scroll | PASS |
| Spec 40 requests inbox `/requests` and self-service `/ess`: desktop + 390, no horizontal scroll | PASS |
| Import page: keyboard Tab reaches the file input; focus is visibly indicated | PASS |
| Employee import template downloads with the reference notes and header | PASS |
| Employee (Sanjay) lands on /ess; 390 px no horizontal scroll | PASS |
| Employee opening /settings/approvals, /core-hr/import, /core-hr/employees sees "403 — Access denied" | PASS |
| Employee navigation hides Import (Settings stays: it is the personal area, visible to all by design in nav-config) | PASS |
| No uncaught page exceptions / console errors | PASS (after the fix below) |
| **End-to-end import as HR (Neha)**: upload a 3-row CSV (2 valid, 1 missing name) → preview shows 3 / 2 valid / 1 invalid with "Row 4, name: …" → choose "Import valid rows and skip invalid rows" → "Confirm import (2 rows)" → the page polls the job → "2 employees created; 1 rows skipped from 3 uploaded"; API confirms batch `committed` and BRW-001/BRW-002 exist; 0 console errors | PASS |

Totals: walkthrough **28/28 checks**, plus the end-to-end import flow.

Defects found and their state:
- **Fixed:** the Spec 40 "All requests" link on `/ess` (`ess-requests-card.tsx`) rendered a Base UI `Button` around a `Link` without `nativeButton={false}`; Base UI warned that native button semantics were removed (accessibility). Fixed; the console is now clean.
- **Open (cosmetic):** after a successful commit the preview header still reads "Batch … · validated" while the API reports `committed`.
- **Open (cosmetic):** a missing name is reported twice for the same row with two wordings ("Enter the employee name." / "Enter the employee's name").
- **Not covered:** dark theme, screen-reader output, the NT-24 failure card and the `?batch=` deep link in the browser, the employment-history import UI, a 5,000-row file.

## 6. Not performed (open)

- **Backup and restore rehearsal of a Neon branch: not performed.** The PRD gate requires "restore rehearsed". It needs Neon access, which this session did not have and was not allowed to use. It is still open.
- **AU-16 weekly backup verification:** an operations item. Not built and not exercised.
- **Neon test branch (`npm run test:integration:neon`): not run.** Only the embedded local Postgres was used.
- **Validation as a job:** upload and preview are still synchronous (Spec 41 names a validation job); a 5,000-row preview has not been timed.
- **5,000-row commit timing** against the new 8-minute transaction limit: not measured.
- **Retention cleanup for skipped / failed staged rows:** no approved retention period (owner decision), so not built or tested.
- **PRD traceability:** updated 2026-12-01 — AC-08 and NT-24 Done; PLT-009 and HRO-005 remain Partial for the items above.

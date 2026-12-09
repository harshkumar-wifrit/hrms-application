# Attendance management: Specs 52–56

**Current owner-authority correction (2026-12-09):** The Organization Owner, identified by `Tenant.ownerUserId`, has `attendance:lock`. The owner does not have `attendance:read-location`, employee Clock In/Clock Out, or ordinary employee self-service. Owner actions remain tenant-scoped and subject to authorization, validation, and audit requirements. The current `ownership.test.ts` passes. Older R-OWN-1 statements below are historical review notes and are superseded by this correction.

**Independent review and verification, 2026-12-09** (local machine only: no Neon, no deployment, nothing committed). This replaces the earlier "all unverified" statement. The source was originally written without any verification; this review applied the migrations to the local development database, fixed the defects listed below, and verified through typecheck, lint, build, unit tests and the real-Postgres integration suite. Browser walkthroughs and a performance baseline were **not** performed (see "Not verified").

Status labels: **IMPLEMENTED AND VERIFIED** (exercised by a passing automated test against real Postgres or by the build/type gates) · **IMPLEMENTED — NOT VERIFIED** (code present and reviewed, no executing test) · **FAILED — FIX REQUIRED** · **DEFERRED** · **BLOCKED — BUSINESS DECISION REQUIRED** · **BLOCKED — TECHNICAL DEPENDENCY**.

Evidence files: `apps/api/src/integration/attendance-management.int.test.ts` (new, 3 end-to-end flows), `isolation.int.test.ts` (29 new attendance route cases), `rls.int.test.ts`, `tenant-scope.int.test.ts`, `permissions.int.test.ts`, `role-template-matrix.int.test.ts`, `audit-route-registry.test.ts`, `openapi` coverage tests.

## Spec 52: Geofencing and punch review

- **IMPLEMENTED AND VERIFIED:** capture cannot be enabled before a notice is published (409); notice publish and location-settings update are audited; the employee sees the notice and must acknowledge the current version (a stale version is 409); a punch from an employee who has not acknowledged stores **no** coordinates and still succeeds; an inside punch stores `inside` with no flag; an outside punch (≈5 km) stores `outside` and is flagged `out_of_fence`; the review queue lists it; reviewing an unflagged punch is 409; review is idempotent; three concurrent reviews create exactly one `PunchReview` and one audit row; an employee cannot review (403). Boundary rule (`distance − accuracy ≤ radius`) read and confirmed in `geofence.ts`.
- **FIXED IN REVIEW (was a production defect):** `markPunchReviewed` locked `PunchLog … FOR UPDATE`, but `PunchLog` is append-only and `hrms_app` holds no UPDATE privilege, so **every punch review failed with 500**. It now serializes on the employee row.
- **IMPLEMENTED — NOT VERIFIED:** branch editor UI, browser one-shot location reading, retention job and its dry run, log redaction of coordinates.
- **BLOCKED — BUSINESS DECISION REQUIRED:** D-12 legal sign-off and a tenant-approved notice before any tenant enables capture (capture defaults off). The organization owner is excluded from `attendance:read-location` — see the owner item under "Open decisions".

## Spec 53: Attendance processing

- **IMPLEMENTED AND VERIFIED:** processing a day and a full month (62-day windows) for real employees; revisions written with actor; the on-demand route queues work (202) and now refuses an id that is not this tenant's employee (404, previously queued as 202 — isolation defect fixed).
- **FIXED IN REVIEW:** roster and holiday change hooks passed ranges longer than 62 days to `processDays`, which refuses them ("Choose 1 to 62 attendance dates"); they now process consecutive 62-day windows (`runAttendanceProcessWindowed`).
- **IMPLEMENTED — NOT VERIFIED:** nightly schedule, missing-punch morning notice (NT-07), overnight-shift and break edge cases beyond the existing evaluate-day unit cases, policy-publish reprocessing hook.
- **DEFERRED:** leave integration (Spec 60); device identity mapping (Spec 74).
- **IMPLEMENTED AND VERIFIED (performance, local embedded Postgres, `src/perf/attendance-processing.perf.test.ts`):** 500 employees, March 2025, 21,000 punches, 15,531 employee-days: full-month processing 574 s (≈37 ms per employee-day, sequential); a nightly two-day run for 500 employees is therefore ≈37 s. **Finding:** month-long reprocessing (e.g. after a policy change) takes ~10 minutes per 500 employees — acceptable for a background job, but worth optimizing before larger tenants.

## Spec 54: Regularization

- **IMPLEMENTED AND VERIFIED:** submit (audited, pending, approval request created); a second open request for the same date is 409; another employee cannot withdraw it (404); withdraw goes through the approval engine (`approval.withdraw`) and the outcome handler (`attendance.regularization.withdrawn`); evidence upload type `regularization_evidence` is employee-uploadable by design (the request references an uploaded document).
- **IMPLEMENTED — NOT VERIFIED:** monthly cap reached, NT-08 near-cap notice, evidence-required rule, approval through to recomputation, evidence download audit.
- **BLOCKED — BUSINESS DECISION REQUIRED:** approval of a regularization on a locked day stays refused; routing it into a post-lock adjustment needs an authority decision and the Spec 62 contract.
- **REVIEW FINDING — BUSINESS DECISION REQUIRED:** when no regularization approval chain is in force, the first employee submission publishes one (`reporting_manager`), so the audit log records an employee as the actor of a tenant-wide configuration change. Recommend seeding the chain at tenant/feature setup instead.
- **DEFERRED:** manager advisory board display (Spec 69).

## Spec 55: Register and corrections

- **IMPLEMENTED AND VERIFIED:** employee's own days; error report on own day only (another's is 404), one open at a time (409); HR correction pins the day, writes a revision, resolves the open error report (audited); employee cannot correct (403); unpin, and unpinning an unpinned day is 409.
- **FIXED IN REVIEW (concurrency):** `correctAttendance` and `unpinAttendance` checked a day read **before** taking the employee lock, so two concurrent unpins both succeeded (duplicate revision, audit row and job) and a concurrent correction recorded a stale "before" in the append-only revision. Both now re-read under the lock; a regression test races two unpins (exactly one 200, one 409) and was confirmed to fail without the fix.
- **IMPLEMENTED — NOT VERIFIED:** register matrix, daily list, exception list UI, filters in the browser. Known limit: the matrix groups the current 100-row page only.
- **BLOCKED — BUSINESS DECISION REQUIRED:** no "dismiss" disposition for an error report (only correction/override resolves it).

## Spec 56: Lock and override

- **IMPLEMENTED AND VERIFIED:** checklist for a processed month (period, planned lock date, zero unprocessed); lock refuses unacknowledged absences (409); an employee cannot lock (403); lock freezes one `AttendanceLockDay` per finalized day; a second lock of the period is 409; an ordinary correction of a locked day is 409; override writes a queued `PostLockAdjustment` measured from the frozen baseline, a second override updates the same adjustment against the baseline, a no-change override is 409; Payroll reads locked adjustments (`attendance:read-locked`) and HR Admin cannot (403); the database refuses UPDATE and DELETE of a baseline row and any change to an adjustment's "before" side, **from the schema owner too**; reopen voids the queued adjustment, a second reopen is 409, a voided adjustment cannot be revived; after reopen ordinary correction works and override is 409.
- **FIXED IN REVIEW (scale defect):** locking a 500-employee month failed: the single lock transaction (checklist + 15,531 baseline rows) ran 21 s against Prisma's 15 s interactive limit and was rolled back with a 500. The baseline is now inserted in 1,000-row chunks and the lock transaction has an explicit, measured 120 s limit (same pattern as the import commit). Re-measured: checklist 0.6 s, lock 9.9 s, register page p50 777 ms / p95 934 ms at 500 employees.
- **FIXED IN REVIEW (before migration):** `GRANT UPDATE ON "PostLockAdjustment"` was table-wide; it is now column-level, plus a `post_lock_adjustment_guard` trigger that freezes identity/before columns and voided rows (migration `20261214120000`).
- **BLOCKED — BUSINESS DECISION REQUIRED:** downstream treatment of voided adjustments and payroll consumption (Spec 62); owner excluded from `attendance:lock` (see "Open decisions").
- **DEFERRED:** payroll snapshot and settlement (Spec 62); leave mutation guards (Spec 60).

## Cross-cutting

- **IMPLEMENTED AND VERIFIED — tenant isolation:** all 9 new tables have RLS enabled, forced and a policy for `hrms_app` (`rls.int.test.ts`); every new model is tenant-scoped by the Prisma extension (`tenant-scope.int.test.ts`); all 29 new attendance routes pass the cross-tenant sweep (own data works, tenant B's ids are 404, smuggled `tenantId` in header/query/body is ignored or refused) — 774/774.
- **IMPLEMENTED AND VERIFIED — audit ledger:** 11 attendance mutation routes AUDITED with the action asserted in an integration test; 2 EXPLICITLY_EXEMPT pending owner sign-off (notice acknowledgement — the consent row is the record; on-demand processing — every changed day gets an actor-attributed revision).
- **IMPLEMENTED AND VERIFIED — schema:** composite tenant foreign keys on every new relation; migrations `20261214140000` (PunchLocation tenant key) and `20261214150000` (relation cascade alignment) added in review; `prisma migrate diff` against the local database reports no drift.
- **IMPLEMENTED AND VERIFIED — notifications:** NT-07 in-app, NT-08 in-app (priority corrected P1 → P2 to match PRD §16), NT-09 in-app + email.
- **BLOCKED — BUSINESS DECISION REQUIRED:** NT-07's PRD channel "MSG" is undefined in the codebase (in-app only today).

## Open decisions (not decided in this review)

1. **Owner authority over attendance lock and location reads.** OWN-10 (decided by the product owner) gives the owner every organizational management function, but the implementation excludes the owner from `attendance:lock` and `attendance:read-location`. `ownership.test.ts` fails on purpose until the owner decides; nothing was granted.
2. **`attendance:approve` per-user override class:** proposed class D (approval authority comes from chains), pending owner confirmation.
3. **Regularization on a locked day** (approval engine refuses; HR override exists).
4. **Voided post-lock adjustments** — Spec 62 reconciliation contract.
5. **Auto-published regularization chain** attributed to the first submitting employee.
6. **Error report dismissal** disposition.
7. **NT-07 "MSG" channel** meaning.
8. **D-12 legal sign-off** before location capture.

## Not verified

- Browser walkthroughs for the six roles and responsive checks — not performed in this session.
- Neon test-branch run (`npm run test:integration:neon`) — excluded by instruction; required before merge because this milestone adds migrations and RLS policies.

## Delivery gates (local, 2026-12-09)

- **IMPLEMENTED AND VERIFIED:** six migrations applied to the local development database after a backup and restore check; Prisma Client regenerated; typecheck clean (api, shared, web); ESLint clean (api, web — three unescaped apostrophes fixed); `npm run build` passes; web unit 308/308; API unit 1847/1848 (the one failure is decision 1); integration suite 2,558 passed / 0 failed / 34 todo across 65 files (one file was lost to an intermittent Windows worker crash, exit 0xC0000409, and passed when rerun alone; the same happened once to a different file earlier), plus the new attendance test re-run after the lock change (3/3); 500-employee baseline passes.
- **BLOCKED — USER INSTRUCTION:** nothing committed, pushed, merged or deployed.

## End-to-end integration pass (2026-12-09, second session)

Local only (embedded Postgres, the running dev API, web and worker). Nothing committed. Decisions are logged in `decisions-made.md` (R51-2, R53-2…R53-4, R54-1, R55-2…R55-4).

### Defects fixed

- **Live view (R51-2):** managers, HR and administrators saw only raw punch counts. They now see each employee's own provisional reading (shift, clock in/out, worked and break minutes, state, flags, policy) from the same evaluator as My Attendance. Rows are paged (50); the summary counts everyone from today's raw punches. Missing configuration is shown per employee with its reason. A first unpaged version timed out in the isolation sweep (≈60–120 ms per employee); paging fixed it.
- **NT-07 (R53-2), short hours (R55-2):** notice criteria now match spec 53; "short hours" is `half_day` without leave (there is no `short_hours` flag).
- **Exceptions (R55-3):** owner, state and next action per spec 55; pending/approved regularizations keep the exception visible with the right owner; links open the register on that employee-day.
- **Regularized days (R53-3):** flagged `regularization_approved`.
- **Regularization chain (R54-1):** system default at creation and reconciliation; never published by an employee's submission.
- **Register/history UI (R55-4):** flag selector, company time zone, phone list of every date, deep links (`view`, `employeeId`, `from`, `to`).
- **Lock checklist:** absence owner is HR when the employee has no reporting manager (as in Exceptions).

### Browser walkthrough (headless Chrome, new test company `attendance-e2e-1209`, one isolated session per user)

Provisioned through `createTenant` (platform path), configured through the API as its owner and HR Admin (branch, department, 4 employee-linked users, shift, default shift, the three starter drafts edited and published). Verified: clock in/out on My Attendance; live view for manager (team only), HR, owner; outsider sees only self; offline punch flagged and in manager's punch review; processing via the worker (missing punch); Exceptions owner/next action; regularization submitted from the calendar; manager approval in Requests; recalculation (Present 8h 55m, flag, revision); exception removed; HR daily list; manager has no correction controls; HR correction (pinned) and unpin (recomputed); employee sees the corrected day; lock checklist counts and lock; manager approval on the locked day refused; correction/regularization on a locked day 409; HR override from the register queues a `PostLockAdjustment` (+0.5/+1 payable) against the baseline; reopen voids, re-lock keeps both baselines and history; owner refused employee-only pages; 390 px layouts without horizontal overflow; every form field labelled.

Read-only checks (no data written) on Study, Acme Textiles, SPH with each user's real effective access: live view, filter options from master data, exceptions, my-attendance eligibility. Acme shows "not configured" with the reason for every employee (no published rules). Study's nightly processing has not run yet: its schedules were created at 05:38 IST today, after the 02:00 slot.

### Open (unchanged, need decisions)

R-OWN-1 (owner and `attendance:lock`/`read-location`, `ownership.test.ts` fails on purpose), R-RBAC-1, R-AUD-1, voided adjustments (Spec 62), error-report dismissal, D-12 legal sign-off. Study, Acme and SPH have no published regularization policy (reconciliation would add an unpublished draft only).

## Final verification pass (2026-12-09, third session)

Local only: embedded Postgres, no Neon, no company or employee deleted, no raw punch or audit row deleted, no reconciliation or policy publication, nothing committed. Decisions are in `decisions-made.md` (MFA-TEST-1, SH-1, SH-2, SELF-1, SELF-2, GEO-1, R-OWN-1).

### Changed in this pass

- **MFA (section 9):** `mfa.int.test.ts` pins its clock to the middle of a TOTP step (`Date` only). Result: 55/55 in isolation, and the full integration suite passes. Production verification is unchanged.
- **Short hours (section 3):** one predicate (`modules/attendance/short-hours.ts`) used by NT-07 and Exceptions. A half day from a late-arrival cutoff is a late arrival; one from incomplete compensation is `incomplete_compensation`; only the rest are short hours. No new status or flag.
- **Self-service independence (section 4):** `/me` and `/me/eligibility` need `attendance:read` or `attendance:check-in` (as `/me/days` already did). Web clock-in off no longer returns 403 for history; the card shows history and hides clock-in controls when the policy or the permission blocks them. The punch route still refuses punches when web punch is off.
- **Geofence (section 7):** `geofence.test.ts` (12 cases) covers the spec 52 boundaries. No behaviour change.

### Verified (automated, real Postgres where marked)

| Item | Evidence |
|---|---|
| Short hours and NT-07 rules | `short-hours.test.ts` (unit); `attendance-management.int.test.ts` NT-07 case (int) |
| Attendance independence (check-in, read, regularize at self) | `attendance-punch-verification.int.test.ts`: a check-in Deny keeps `/me`, `/me/days` and eligibility at 200 (int); `role-template-matrix.int.test.ts` (int, 13 templates) |
| Web clock-in off keeps history | `attendance-punch-verification.int.test.ts` (int) |
| Geofence: inside/outside, accuracy boundary (100 m accepted, 101 m imprecise), 400 m imprecise, distance bands, unavailable, invalid fence | `geofence.test.ts` (unit, 12/12) |
| Geofence: capture switches, notice acknowledgement, punch review, concurrent review, coordinates absent without consent | `attendance-management.int.test.ts`, `attendance-punch.int.test.ts` (int) |
| Lock, override, reopen, audit and entity isolation | `attendance-management.int.test.ts` (int): one end-to-end lock flow and the override/reopen steps. Concurrency and per-entity lock cases are **not** separately tested (see gaps) |
| Route isolation and audit ledger for attendance routes | `isolation.int.test.ts`, `audit-route-registry.test.ts` (int/unit) |

### Not verified in this pass

- **Browser walkthrough, screenshots, mobile 360/390 px, keyboard accessibility, Employee History visual check:** no browser tool was available in this session. Nothing in this pass was browser-tested. The earlier walkthrough (the "Browser walkthrough" section in the second-session notes) does not cover the self-service change made here.
- **500-employee live attendance performance:** not re-measured in this pass. The figures above are from the earlier local run (`src/perf/attendance-processing.perf.test.ts`).
- **Neon test branch:** not run (excluded by instruction; required before merge).
- **Owner authority (section 6):** unchanged. Granting `attendance:lock` and `attendance:read-location` to the owner is a product decision (R-OWN-1). `ownership.test.ts` still fails on purpose.

### Gaps found, not fixed

- Concurrent lock and processing, audit rollback on a failed lock, and reopen-then-relock history have no dedicated integration case.
- Authorized HR override of a locked-day regularization: a manager's approval on a locked day is refused (409), and HR's generic override exists. There is no direct route from an approved regularization to a post-lock adjustment; that needs the Spec 62 contract.
- Exception kinds `incomplete_compensation` is new in this pass; the web list renders the type text generically, so no web change was needed.

### Gate results (this pass, final run)

- API unit: 1868 passed, 1 failed (`ownership.test.ts`, deliberate R-OWN-1). Web unit: 315/315.
- Integration: 66 files, 2581 passed, 34 todo, 0 failed (exit 0).
- Typecheck (api, web, shared) and ESLint (api, web): clean.
- `npm run build` (prisma generate, shared, web, api): passes.

## Appendix: original acceptance criteria (verbatim from each spec's Testing section)

Copied unchanged on 2026-12-09 from `context/features/phase-2/52-56`. The status above maps to these items; a criterion not listed in a status line is not claimed as verified.

### 52-geofencing


1. **Given an out-of-fence punch, when it is saved, then it is accepted with a review flag and appears in the manager's exceptions list**
2. Inside the fence → no flag; 30 m outside with 50 m accuracy → inside; accuracy 400 m → `location_imprecise`
3. Location permission denied → punch accepted with `location_unavailable`
4. A manager's JSON for the punch has no coordinates (absent, not null); HR and the employee see them; HR Executive outside their department → 404
5. Retention: rows older than 90 days deleted by the job, one audit row with the count, `PunchLog` untouched
6. Switches off (the default) → no location requested, no `PunchLocation` rows
7. Marking reviewed writes a `PunchReview` with the note; the punch row is unchanged; a reviewer outside scope → 404
8. The notice is shown once; its acknowledgement stores the version and time
9. Log-redaction test: coordinates never reach a log line
10. All five states, 390px, keyboard
11. `npm run test`, `test:integration`, `lint`, `build` pass

### 53-attendance-processing


1. Run the processor twice over a week → identical rows and no revision from the second run
2. AC-03: a v2 rule effective 1 Nov published on 3 Nov; reprocess 30 Oct–2 Nov → October days unchanged, November days revised with reason `policy_change`
3. A device punch at 09:01:10 and a web punch at 09:01:40 → one in-punch in the evaluation, both raw rows kept
4. Night shift 22:00–06:00 → hours attributed to the start date
5. A locked date is skipped; a pinned day keeps its status and the revision shows the engine's view
6. No punches on a working day → absent; NT-07 once the next morning; rerunning → no second notice
7. Worked on a holiday → status holiday with minutes, nothing accrued
8. Processing tenant A changes no row of tenant B; on-demand for an employee outside scope → 404
9. 500 employees × 1 day processed within a time recorded for spec 76
10. `npm run test`, `test:integration`, `lint`, `build` pass

### 54-regularization


1. Missing out punch on 3 Nov → request with 18:30 → manager approves → the day is recomputed present, with a `regularization` revision
2. Reject without a comment → refused by the UI and the API; with one → the employee sees the reason (NT-04)
3. Cap 3: the second request raises NT-08 once; the fourth is refused naming the cap
4. **Given a locked month, when a manager approves a regularization for a locked day, then the system refuses and tells them to request an HR override** (lock row inserted directly until 56)
5. An approver outside the team cannot act; a delegate can (38); a Team Lead without a delegation cannot
6. Evidence is visible to the approver, HR and the employee, and to nobody else
7. The advisory list names a frequent requester; their days, pay and requests are unaffected
8. A second open request for the same day → 409; another tenant's id → 404
9. The request shows in `/requests` with holder, age and escalation time
10. All five states, 390px, keyboard
11. `npm run test`, `test:integration`, `lint`, `build` pass

### 55-attendance-register


1. **Given a shift starting 09:30 with 10 minutes' grace, when an employee punches at 09:42, then the day shows late with the rule and minutes late visible to the employee** — on `/ess/attendance`, after processing
2. A manager sees only their team; a member outside the chain → 404; no correct action in the UI and 403 from the API
3. HR Executive correcting outside their department → 404; inside, with a reason → pinned day, revision and audit row in one transaction; a forced audit failure leaves the day unchanged
4. Reprocessing leaves a pinned day's status alone; unpin with a reason returns it to the engine's value
5. No route updates or deletes a punch (route-list test)
6. The employee sees their own coordinates; the manager's JSON has none
7. The exceptions tab lists a missing punch with "regularize" as the next action; it disappears once the regularization is approved
8. A correction on a locked day → 409 naming the lock (lock row inserted directly until 56)
9. All five states; the calendar usable at 360 px; keyboard
10. `npm run test`, `test:integration`, `lint`, `build` pass

### 56-attendance-lock


1. **Given a locked month, when a manager approves a regularization for a locked day, then the system refuses and tells them to request an HR override** (with a real lock)
2. Lock October for entity A: processing skips A's October dates; entity B's are unaffected
3. Holiday, roster and correction changes on a locked date → refused naming the period (leave cases are added by 60)
4. NT-09 at T−3 and T−1 days only to managers with open items, once each; rerunning → no duplicate
5. Override needs a reason; the change applies; a `PostLockAdjustment` is queued with the deltas; revision and audit rows; the locked figures are unchanged (62's snapshot, once it exists)
6. **Given a locked period, when an attendance change affects it, then locked amounts do not change and an adjustment is queued for the next period** (AC-10, attendance side)
7. Payroll Admin reads October (locked); November (open) → empty or 404; cannot correct
8. Organization Admin and managers → 403 on lock and override
9. Reopen with a reason → dates editable again, audited; re-lock writes a new snapshot version
10. `npm run test`, `test:integration`, `lint`, `build` pass

# Phase 2 Complete Requirements

Analysis document, 2026-12-02. One place that summarises every Phase 2 feature (specs 44–76): purpose, PRD IDs, dependencies, backend, frontend, database, permissions, integrations, acceptance criteria and status. **The specs themselves stay authoritative.** If this file and a spec disagree, the spec wins, and the difference should be logged in [phase-2-gaps-and-decisions.md](phase-2-gaps-and-decisions.md).

**Companion documents:** [settings inventory](phase-2-settings-inventory.md) (setting IDs T/E/B/G/SH/EMP/P/C) · [client policy requirements](phase-2-client-policy-requirements.md) · [client questionnaire](phase-2-client-questionnaire.md) · [test data requirements](phase-2-test-data-requirements.md) · [gaps and decisions](phase-2-gaps-and-decisions.md) (G-numbers) · existing: [features/phase-2/README.md](features/phase-2/README.md) (order, permissions, PRD coverage), [phase-2-policy-coverage.md](phase-2-policy-coverage.md) (intake matrix), [pilot.md](pilot.md).

## 1. Where things stand (2026-12-02)

- **Phase 1 is not formally accepted.** Spec 42 is verified locally, but owner sign-offs, GitHub CI and the Neon runs are still open (`spec-42-progress.md`). Specs 40–41 (and the 42–43 work) are integrated but **uncommitted** on `feature/40-self-service-requests`. The Phase 2 README says "Building 45+ starts only when spec 42 is green".
- **Spec 44 is in progress and blocked.** `pilot.md` and `phase-2-policy-coverage.md` exist. D-2 is open: no pilot is named and no policy document has been received. Decisions P2K-1…P2K-8 are recorded as open or proposed (`decisions-made.md` → "Phase 2 kickoff").
- **No Phase 2 code exists.** Leftover Increment-1 placeholders sit in the schema: `Shift` (one "General" shift, grace 15, half day 240), `PunchLog` (device-only, `in`/`out`/`unknown`), `AttendanceDay` (v1 columns), `LeaveRequest` (free-text type), `LeaveBalance` (never used), `AttendanceStatus` enum (`present`, `late`, `half_day`, `absent`, `leave`, `holiday`, `weekly_off`), `Device`, `DeviceUserMap`. Phase 1 pieces that Phase 2 builds on: `PolicyVersion` (with a `group` scope but no group table), `PeriodLock` and `isDateLocked` (no writer yet), `NotificationPreference.quietFrom/quietTo` (unread), the approval engine (37–39), jobs (29), notify (30), documents (36), import (41), and `LegalEntity.fiscalYearStartMonth`.
- **Traceability:** every Phase 2 P1 ID has a "planned NN" spec. The §15 report IDs (RPT-A1…O2) have no rows yet (G-39).

## 2. Feature table (all 33)

| # | Title | Purpose | Depends on | Status |
|---|---|---|---|---|
| 44 | Phase 2 kickoff: pilot policy intake and open decisions | Get the pilot's real policies, map each rule to configuration, record D-2/D-8/D-9/D-10/D-12/Q-1/Q-2/SSO decisions, list legal review items | 42 | **In progress, blocked** (no pilot, no documents) |
| 45 | Notifications v2: digest, quiet hours, template editor | Prepare notify for Phase 2's flood of daily notices | 30, 44 | Not started (quiet columns exist, unread) |
| 46 | Basic onboarding checklist, joining form, module tasks | Joiners fill their form before day one. Joining confirmation creates owner tasks. Probation end date set | 34, 35, 36, 30, 29, 44 | Not started |
| 47 | Resignation workflow and notice calculation | Resign → approve → accept. Last working day proposed from notice policy. Future exit event | 35, 37, 38, 33, 30 | Not started |
| 48 | Holiday calendars per location | Per-branch yearly calendars with optional holidays, and `holidayFor` service | 24, 33, 35, 44 | Not started |
| 49 | Shift master and roster | Effective-dated shifts (fixed, rotating, flexible), assignments, overrides, branch time zones, `scheduleFor` | 48, 33, 35 | Not started (placeholder `Shift`) |
| 50 | Attendance rules, employee groups, day evaluator | `attendance_rules` and `attendance_period` policies, groups, the pure `evaluateDay` | 49, 33 | Not started |
| 51 | Web and mobile clock-in / clock-out | Server-timestamped punches, idempotency, offline sync, instant provisional status | 50, 23, 28 | Not started (placeholder `PunchLog`) |
| 52 | Geofencing and punch review | Location at punch only (off by default), out-of-fence flagged not rejected, review list, retention | 51, 24, 44 | Not started |
| 53 | Attendance day processing and missing-punch notices | Nightly, on-demand and event-driven processing into the final `AttendanceDay`, revisions, NT-07 | 50, 51, 48, 29, 30 | Not started (placeholder `AttendanceDay`) |
| 54 | Attendance regularization | Requests within a cap, approval through the engine, recompute, advisory list | 53, 37, 38, 36, 52 | Not started |
| 55 | Attendance register, My attendance, HR corrections | Employee, manager and HR views. Pinned HR corrections with reason and audit | 53, 54, 52 | Not started |
| 56 | Attendance lock, HR override, post-lock adjustments | Lock per entity and period, pre-lock checklist, NT-09, override → queued adjustment, Payroll Admin sees locked data only | 55, 54, 50, 33 | Not started (`PeriodLock` exists, no writer) |
| 57 | Leave types and leave policy | `LeaveType` and versioned `leave_rules`, eligibility service | 48, 50, 33, 44 | Not started |
| 58 | Leave ledger, balances, adjustments, opening balances | Append-only ledger, `balanceOf`, HR adjustments, opening-balance import, property tests | 57, 41, 28 | Not started (`LeaveBalance` placeholder to drop) |
| 59 | Leave accrual, year-end carry-forward and expiry | Idempotent accrual job, mid-year policy adjustment, simulated and confirmed year-end, NT-11 | 58, 46, 35, 29, 30 | Not started |
| 60 | Leave application, approval and cancellation | Apply with live checks, engine approval, ledger debit, cancel/consent, certificates | 58, 57, 49, 48, 53, 56, 37, 38, 36 | Not started (placeholder `LeaveRequest`) |
| 61 | Team leave calendar and conflict warnings | Team calendar, `leave_conflict` warning, inbox calendar strip | 60, 40, 48 | Not started |
| 62 | Loss of pay and locked-period inputs | LOP per day, immutable snapshot at lock, CSV export for the pilot's payroll | 56, 60, 53 | Not started |
| 63 | Approvals around absence, working-time SLAs | Reroute around approvers on leave or disabled, SLA on working days, substitute suggestions | 60, 38, 48, 50 | Not started (extension points in 37/38) |
| 64 | Announcements | Audience-targeted announcements with read tracking | 24, 50, 44 | Not started |
| 65 | Policy hub and acknowledgements | Versioned policy documents, NT-13, acknowledgements, keyword search, rule links | 36, 64, 30, 45 | Not started |
| 66 | Employee home | `/ess` cards: punch, balances, waiting on others, due from me, announcements, documents | 51, 58, 60, 40, 46, 64, 65, 36 | Not started (spec 40 card exists) |
| 67 | Report library, exports, workforce reports | Report registry and framework, exports, saved views, RPT-A1/O1/O2 | 35, 37, 36, 46, 47, 29, 44 | Not started |
| 68 | Attendance and leave reports, scheduled delivery | RPT-A2/A3/L1, scheduled sign-in links (AU-13) | 67, 53, 56, 58, 60 | Not started |
| 69 | Manager team view and live attendance board | Live today board, manager widgets, advisory notes | 53, 52, 54, 60, 61, 46 | Not started |
| 70 | HR dashboard | Counters, charts, today's exceptions, widgets | 67, 68, 69, 36, 46, 47 | Not started |
| 71 | Mobile shell, PWA, accessibility pass | Bottom bar, card tables, installable PWA, offline punch queue, Playwright e2e, axe, timed journeys | 66, 51, 60 | Not started |
| 72 | Effective-dated org changes, bulk employment changes | `OrgUnitChange`, branch-to-entity move, bulk changes with preview and undo | 35, 41, 56 | Not started (HRO-001/005 Partial) |
| 73 | Biometric punch connector *(optional)* | File import first, then push (ADMS) or gateway pull, as Q-1 decides | 53, 15, 29, 41, 44 | Not started (device registry exists). **Build only if 44 records devices** |
| 74 | Device user mapping and health *(optional)* | Effective-dated mapping, unmapped list, offline detection, NT-24 | 73 | Not started. **Only with 73** |
| 75 | SSO through OIDC or SAML *(optional)* | Provider login matched to existing users. Our sessions, roles and MFA stay | 31, 32, 27, 44 | Not started. **Build only if 44 records SSO demand** |
| 76 | Phase 2 gate | Pilot month, edge-case/property/matrix suites, domain and UAT sign-off, performance, threat model, docs reconciliation | 44–75 | Not started |

## 3. Feature details

Format: **PRD** IDs implemented · **Backend** · **Frontend** · **DB** · **Perms** (new keys and existing keys used) · **Integrations** · **Acceptance** (PRD Given/When/Then in quotes, then the spec's key tests) · **Settings** used (inventory IDs). "Module" is the `ModuleCode` the routes are guarded by.

### 44 Phase 2 kickoff
- **PRD:** §18 Phase 2 dependencies, D-2, D-8, D-9, D-10, D-12, Q-1, Q-2, R-03, §13 legal rows, §12 optional integrations.
- **Backend / Frontend / DB:** none. Documentation only.
- **Deliverables:** `pilot.md` · `phase-2-policy-coverage.md` (one row per pilot rule → configuration or exception) · dated decisions in `decisions-made.md` · legal review list · specs edited before they start · traceability "planned NN".
- **Acceptance:** coverage matrix with no unmapped row · every exception resolved · dated entries for D-2, D-8, D-9, D-10, D-12, Q-1, Q-2, SSO · no pilot personal data and no pilot value in code, migrations, seeds or defaults.
- **Status:** files created. Items 1–3 are blocked on D-2 and the documents.

### 45 Notifications v2 (module: none, platform service)
- **PRD:** NTF-003, NTF-001 (editor), §6.3 quiet hours and acceptance, NTF-002 unchanged.
- **Backend:** `priority: urgent | normal | low` required on every notification type (unit test). Quiet-hours hold moves the email job's `runAt` to the window end (urgent never held; in-app always immediate). Daily digest `JobSchedule` per tenant with a per-user-per-day idempotency key. Template override validation (unknown variable refused, whitelist kept).
- **Frontend:** Settings → Notifications (quiet hours, digest time, templates editor with live preview and reset). User preferences add the quiet-hours override and digest switch. Mandatory categories shown locked.
- **DB:** tenant quiet-hours and digest columns. Digest link on the delivery row. The existing `NotificationPreference.quietFrom/quietTo` are used.
- **Perms:** `settings:manage` (editor).
- **Acceptance:** "Given an approval pending, when the manager has disabled email, then the in-app item still appears" · normal at 22:30 → email 08:00, urgent → immediately · digest groups 3 low notices, none → no email, rerun → nothing · NT-01 never digested · unknown variable refused, audit row.
- **Settings:** T2–T6, EMP8–EMP10. **Needs sign-off:** the priority list (G-06).

### 46 Onboarding checklist, joining form, module tasks (module: `core_hr`)
- **PRD:** ONB-001, ONB-002 [Config], AU-07, TSK-006 (module tasks only), NT-19, W-4 steps 5–6.
- **Backend:** pre-joining derived from a future `join` event · joining form sections with verification status (not started/submitted/verified/returned) · bank entered here stays `pending` until verified · `OnboardingTemplate` (most specific match wins, versioned) · joining confirmation → `TaskBundle` of `Task`s (owners resolved: manager, role pool, named user, joiner), idempotent · cancel joining → cancel all open tasks and add an exit event "did not join" · `createTasks(tx, …)` is the only writer · daily reminder and overdue job · probation end date from `probation_period` on day one.
- **Frontend:** `/ess/joining`, Settings → Onboarding (with preview), `/tasks` "My tasks", `/core-hr/onboarding` bundles.
- **DB:** `OnboardingTemplate` (+ versions, items), `TaskBundle`, `Task`, verification status per section and document, `Employee.probationEndDate`.
- **Perms:** new `onboarding:configure`, `onboarding:manage`.
- **Acceptance:** template "−3 days IT, day 0 manager", joining 10 Dec → tasks due 7 and 10 Dec, NT-19 once each · double confirm → one bundle · pre-joiner sees only the form · cancel → all tasks cancelled, exit event · overdue reminder once · role-pool task leaves both lists · probation end from a 6-month policy, cleared by confirmation · template change keeps old bundles.
- **Settings:** T7, P1.1, EMP2, C4.

### 47 Resignation and notice calculation (module: `core_hr`)
- **PRD:** ONB-006 [Config], NT-21, W-5 steps 1–2, §6.12 rules (proposed last day, HR adjusts with reason, buyout/waiver approved), withdraw before acceptance.
- **Backend:** `notice_period` policy (probation and confirmed lengths, days or months) + `Employee.noticePeriodOverride` · proposed last day: from the day after submission, N calendar days, or the same day N months later minus one day · `Resignation` model with shortfall and decision (waiver/buyout/none) · approval source `resignation`, default chain manager → HR Admin (final step = acceptance) · `onApproved` → future `exit` event · withdrawal only before acceptance · one open resignation.
- **Frontend:** `/ess/resignation` (shows the proposed date and its source before submit), `/core-hr/exits`.
- **DB:** `Resignation`, `Employee.noticePeriodOverride`.
- **Perms:** new `resignation:submit` (SELF_SERVICE), `resignation:manage`.
- **Integrations:** settlement (PAY-011) receives the waiver/buyout decision in Phase 3.
- **Acceptance:** "Given a 60-day notice policy and resignation on 1 March, when HR accepts it, then the proposed last working day is 30 April (shown with the policy used)" (the clearance-task half is ONB-007, P2) · 2 months → 30 April, 90-day override wins · NT-21 once to a manager who is also approver · HR date change needs a reason · withdraw after acceptance refused · second open → 409.
- **Settings:** P2.1–P2.2, EMP1, C5. **Needs sign-off:** retracting an accepted resignation (G-37).

### 48 Holiday calendars (module: `attendance`)
- **PRD:** LVE-007, §13 per-branch holiday lists [Config], §6.6 holiday precedence input.
- **Backend:** `HolidayCalendar` (+ `Holiday`, `HolidayCalendarBranch`), company default per year · holidays from the branch **on that date** · optional picks up to `optionalAllowance`, cancellable before the date · locked dates refused · `holiday.changed` hook · `holidayFor`, `holidaysBetween` services.
- **Frontend:** `/attendance/settings` → Holidays (copy from last year, CSV import with preview, branch assignment, publish). ESS calendar and next holidays.
- **DB:** 3 new tables + optional-pick table.
- **Perms:** new `holiday:manage`.
- **Acceptance:** transfer Bengaluru → Pune switches calendars on the date · allowance 2, third pick refused · locked-date change refused · CSV errors listed by row · branch without calendar → company default.
- **Settings:** B6, C1, C2, EMP7. **Open:** module code for leave (Q-3), optional-holiday approval (F-11), F-15 vs PR-2 (G-35).

### 49 Shift master and roster (module: `attendance`)
- **PRD:** ATT-003, §6.6 midnight rule, §17 area 5 (time zones), §11 `shift_roster`.
- **Backend:** `Shift` + `ShiftVersion` (exclusion constraint), `RotationPattern`, `ShiftAssignment` (no overlap), `RosterOverride`, bulk assignment with preview and one batch audit row · `Branch.timezone` · `scheduleFor` (source override > assignment > branch default > company default) · lock check · `roster.changed` hook · migration of placeholder `Shift`.
- **Frontend:** Shifts tab, `/attendance/roster` (week/month grid, card per employee on phone).
- **DB:** 5 new tables, `Branch.timezone`.
- **Perms:** new `shift:manage`, `roster:assign`.
- **Acceptance:** night shift 22:00–06:00 IST → 16:30Z–00:30Z, belongs to start date · Dubai branch zone · London DST · version from 1 Dec · rotation days 1/5/6/11 · bulk assign 40 with overlaps flagged · override > assignment > branch > company.
- **Settings:** B1, B7, SH1–SH19, EMP3, EMP4.

### 50 Attendance rules, groups, day evaluator (module: `attendance`)
- **PRD:** ATT-002 [Config], ATT-006 (rules), §6.6 effective dating and precedence, §6.6 AC 1 (evaluator), AC-03, OBJ-2, OBJ-5, §14 domain-reviewed tests.
- **Backend:** `EmployeeGroup` + members (one per employee per date), `policyScopeFor` · policy types `attendance_rules`, `attendance_period` · weekly offs in `scheduleFor` · `evaluateDay` pure (no Prisma, no clock), status + flags + minutes + fractions + explanation · fixed precedence (HR correction > leave > holiday/weekly off > punch rules) · 60 s merge · case table reviewed by a domain expert.
- **Frontend:** Settings → Policies → Groups. "How a day is decided" on the Policies screen.
- **DB:** 2 group tables (exclusion constraint).
- **Perms:** `policy:configure` (groups and these types).
- **Acceptance:** "Given a shift starting 09:30 with 10 minutes' grace, when an employee punches at 09:42, then the day shows late with the rule and minutes late visible" (evaluator returns `late`, 12 min, explanation) · AC-03 v1/v2 on 31 Oct / 1 Nov · group beats branch, shift beats group · Nov 2026: 14 and 28 off, 7 and 21 working · every case has an expected output · two groups on one date refused.
- **Settings:** G1, G2, P3.1–P3.14, P4.1–P4.2. **Open:** status vocabulary (G-07), threshold validation (G-15), half-day-if-late outcome (G-16), lateness penalties (G-17), domain reviewer (G-18).

### 51 Web and mobile clock-in (module: `attendance`)
- **PRD:** ATT-001, ATT-006 (breaks), §6.6 story 1, offline/clock-drift exception, §14 burst 10/s, §12 idempotency.
- **Backend:** `PunchLog` generalised (source, nullable device, employee, directions incl. breaks, `capturedAt`, `idempotencyKey` unique per tenant, `reviewFlags`, `clientMeta`; still append-only) · `POST /api/attendance/punches` (employee from session) · offline/clock-drift rules, `maxOfflineHours` · provisional status from `evaluateDay` · single-statement insert · load script.
- **Frontend:** ESS punch card (big button, today's punches, provisional status, break buttons when tracked), 360 px.
- **DB:** `PunchLog` migration with check constraints.
- **Perms:** existing `attendance:check-in`.
- **Acceptance:** server time used, client clock ignored · same key ×3 → one row · offline 3 h → `offline_sync`, future → `clock_drift`, beyond window → 400 · 09:42 → "late by 12 min" · breaks only when tracked · body `employeeId` ignored · DB refuses UPDATE/DELETE · 10/s for 10 min, no loss, p95 < 1.5 s.
- **Settings:** P3.8, P3.13, P3.14.

### 52 Geofencing and punch review (module: `attendance`)
- **PRD:** ATT-004 [Config], §6.6 AC 3, location-at-punch rule, §11 coordinates (HR and employee, 90 days), §13 monitoring, D-12, AU-12 (coordinates).
- **Backend:** branch coordinates, radius and accuracy · tenant switch (reason required) · one reading at punch · decision (inside / `location_imprecise` / `out_of_fence` with band / `location_unavailable`), never rejected · `PunchLocation` separate from `PunchLog` · retention delete job (DELETE grant on that table only, audit row with the count) · log redaction · `PunchReview` · versioned notice and acknowledgement.
- **Frontend:** branch sheet fields, `/attendance/review`, employee notice dialog.
- **DB:** `PunchLocation`, `PunchReview`, notice version + acknowledgement, branch columns.
- **Perms:** new `attendance:approve`, `attendance:read-location`.
- **Acceptance:** "Given an out-of-fence punch, when it is saved, then it is accepted with a review flag and appears in the manager's exceptions list" · accuracy rules · manager JSON has no coordinates · retention deletes, punch untouched · switches off → nothing captured · notice acknowledged once.
- **Settings:** T9–T11, B2–B5, P3.12. **Open:** D-12 counsel review (G-19), AU-12 dry run (G-20).

### 53 Attendance day processing (module: `attendance`)
- **PRD:** ATT-007, AU-01, ATT-006 (net hours), NT-07, W-2 step 1, §11 one day per employee per date.
- **Backend:** `AttendanceDay` v2 columns, `AttendanceDayRevision` (append-only) · `processDays` (schedule → holiday → punches in shift −4 h…+6 h → regularization and leave via services → evaluator → upsert on `inputsHash` change) · skip locked dates, keep pinned days · nightly at 02:00 tenant time (yesterday and the day before), on-demand ≤ 62 days, event hooks · NT-07 at `missingPunchNoticeAt`, once per employee per date.
- **Frontend:** none of its own (feeds 55, 69).
- **DB:** `AttendanceDay` migration, `AttendanceDayRevision`.
- **Perms:** `attendance:correct` (on-demand).
- **Acceptance:** two runs → identical, no revision · AC-03 reprocess · 30-second cross-source merge · midnight attribution · locked skipped, pinned kept · absent → NT-07 once · holiday work, nothing accrued · tenant A never touches B · 500 × 1 day timed.
- **Settings:** T8.

### 54 Regularization (module: `attendance`)
- **PRD:** ATT-008 [Config], W-2 steps 2–5, NT-04, NT-08, §6.6 AC 2, MGR-001, UF-O.
- **Backend:** `regularization` policy · request checks (days back, lock, cap counting pending + approved, one open per day) · `Regularization` + approval source with optional `approvePermission` = `attendance:approve` · NT-08 when one request is left · `onApproved` re-checks the lock, then enqueues recompute · advisory list (no effect on status or pay).
- **Frontend:** request form from a day or the NT-07 link. Approver detail with punches, explanation, count against cap, evidence.
- **DB:** `Regularization`. Engine gains `approvePermission`.
- **Perms:** new `attendance:regularize` (SELF_SERVICE). Approval needs `attendance:approve`.
- **Acceptance:** "Given a locked month, when a manager approves a regularization for a locked day, then the system refuses and tells them to request an HR override" · approve → recompute with revision · reject needs a comment · cap 3: NT-08 on the 2nd, 4th refused · Team Lead only via delegation · evidence visibility · advisory changes nothing.
- **Settings:** P5.1–P5.5, C5. **Open:** kinds list and "on duty" semantics (G-22).

### 55 Attendance register, My attendance, HR corrections (module: `attendance`)
- **PRD:** ATT-007 (exceptions), §6.6 permissions, §6.6 AC 1 (shown to the employee), AC-01, AC-02, OBJ-5, principle 3, UF-O.
- **Backend:** register queries by scope · exceptions with owner and next action · HR correction pins the day (reason, revision, audit in one transaction; failed audit rolls back) · unpin with reason · lock refusal · no punch update route.
- **Frontend:** `/ess/attendance` (month calendar / day cards, explanation, raw punches, Regularize, Report an error, period summary), `/attendance` register + raw-punches drawer + Exceptions tab.
- **DB:** none new (uses 53).
- **Perms:** `attendance:read` added to SELF_SERVICE. Existing `attendance:correct`. Coordinates need `attendance:read-location`.
- **Acceptance:** the 09:42 criterion on `/ess/attendance` · manager team only, no correct action · HR Exec scope and atomic correction · pinned survives reprocess · no punch edit route · exceptions tab clears after regularization · correction on a locked day → 409.

### 56 Attendance lock, HR override, post-lock adjustments (module: `attendance`)
- **PRD:** ATT-014, NT-09, AC-10 (attendance), §6.6 AC 2, PLT-007, §7 Payroll Admin locked data only, §18 gate.
- **Backend:** periods per entity from `attendance_period` · pre-lock checklist (unprocessed days blocking, others acknowledged) · lock = `PeriodLock` + audit (+ 62 snapshot) in one transaction · every date-touching write refuses locked dates · NT-09 at T−3 and T−1 days · override per employee-day with reason → `PostLockAdjustment` queued · reopen with reason · re-lock writes a new snapshot version · `attendance:read-locked`.
- **Frontend:** `/attendance/lock` checklist, lock, override, reopen.
- **DB:** `PostLockAdjustment`. `PeriodLock` used.
- **Perms:** new `attendance:lock` (hr_admin only), `attendance:read-locked` (payroll_admin, replacing its `attendance:read`).
- **Acceptance:** locked regularization refusal (real lock) · lock entity A only · NT-09 twice, once each · "Given a locked period, when an attendance change affects it, then locked amounts do not change and an adjustment is queued for the next period" · Payroll Admin sees locked month only · Org Admin 403 · reopen and re-lock versioning.
- **Settings:** P4.1–P4.2. **Open:** auto vs manual lock (G-23), inter-entity transfers (G-24), NT-09 timing (G-45).

### 57 Leave types and leave policy (module: `attendance`)
- **PRD:** LVE-001 [Config], LVE-002/003 (rules), §6.7 overdraft rule, mid-year change exception, PLT-007, AC-03, design rule 6.
- **Backend:** `LeaveType` (fixed category list, paid, unit, deactivate only) · `leave_rules` with a block per type · `registerPolicyType` gains `publishPermission` (`leave:policy`) · `leaveRulesFor`, `checkEligibility` (quotes rule and version, never returns gender).
- **Frontend:** `/attendance/settings` → Leave types & policies.
- **DB:** `LeaveType`.
- **Perms:** existing `leave:policy`.
- **Acceptance:** maternity women-only, rule quoted · 90-day tenure · AC-03 1.5 → 1.75 on 1 Jan · branch beats company, group beats branch · negative cap → 400 naming the key · `policy:configure`-only role → 403 · deactivated type hidden, kept · no gender in responses.
- **Settings:** C3, P6.1–P6.22, E1. **Open:** NT-11 keys (G-29), leave-year scope (G-30), hour-unit fractions (G-33), statutory leave counsel (G-46).

### 58 Leave ledger, balances, adjustments, opening balances (module: `attendance`)
- **PRD:** LVE-005, §11 ledger and idempotency, §6.7 ledger rules, HR adjusts with logged reason, AC-02 (leave), §17 area 2.
- **Backend:** `LeaveLedgerEntry` (11 kinds, idempotency key unique per tenant, append-only by grants and trigger) · `balanceOf` with opening/credited/taken/adjusted/reserved/available/expiring · adjustment with reason and audit (before/after) · import kind `leave_opening_balance` (key `import:{batchId}:{row}`) · fast-check property tests · drop `LeaveBalance`.
- **Frontend:** `/ess/leave` balance chips → ledger list. HR adjustment form. Import screen (spec 41 flow).
- **DB:** `LeaveLedgerEntry` (+ index employee/type/date), `ImportKind` value.
- **Perms:** new `leave:read`, `leave:adjust`.
- **Acceptance:** property tests · duplicate key → one entry · DB refuses UPDATE/DELETE · reason required, auditor reads before/after · import errors listed, all-or-nothing vs partial, re-import posts nothing · available = balance − reserved + overdraft.
- **Settings:** EMP5, EMP6, P6.9.

### 59 Leave accrual, year-end carry-forward and expiry (module: `attendance`)
- **PRD:** LVE-002/003 (execution), AU-02, AU-03, NT-11, §6.7 mid-year and pro-rata exceptions, §17 area 2.
- **Backend:** daily accrual job (keys `accrual:{employee}:{type}:{period}`), joiner pro-rata, probation behaviour, nothing after exit, back-dated changes → `policy_adjustment` · one `policy_adjustment` on a mid-year entitlement change, with explanation · year-end simulation (screen + CSV) → confirm job posts `carry_forward`/`lapse`/`encashment_due` equal to the simulation, refused if data changed · `LeaveEncashment pending_payroll` · daily expiry posting · NT-11 (low priority).
- **Frontend:** Year-end screen (simulate, download, confirm).
- **DB:** `LeaveEncashment`.
- **Perms:** `leave:policy` (year-end).
- **Acceptance:** monthly 1.5 twice same day → once, 4.5 after 3 months · 12/yr, months method, cut-off 15th, joining 16 Mar → 9.0 · one `policy_adjustment` · year-end equals simulation, refused after change · expiry date and NT-11 once · probation "no accrual" waits for confirmation · nothing after exit · per-tenant context.
- **Open:** pro-rata formula (G-31), negative balance at year-end (G-32), claw-back (G-34), PR-2 (G-35).

### 60 Leave application, approval, cancellation (module: `attendance`)
- **PRD:** LVE-004, W-1, §6.7 rules (overdraft, locked period, cancel consent), §6.7 AC 1, story (half day, cancel before approval), NT-01, NT-04, 30-second journey, design rule 6, precedence, AC-01, §11 medical documents.
- **Backend:** new `LeaveRequest` (sessions, hours, days computed excluding weekly offs and holidays, unpaid days, statuses incl. `cancellation_pending`) · checks (eligibility, notice, days back, consecutive, overlap, document, balance with reservation and overdraft → block or convert-with-consent) · locked period refused, HR on-behalf via override → `PostLockAdjustment` · approval source `leave` (`approvePermission` `leave:approve`) and `leave_cancellation` · `onApproved` debit (key `leave:{id}`) + recompute · reject releases the reservation · edit = new round · cancel before start → reversal, after start → original approver consents · medical certificate hidden without `field:medical:read`.
- **Frontend:** `/ess/leave/apply` with live preview (days and exclusions, balance before/after, rule quotes linking the policy hub, team conflicts).
- **DB:** `LeaveRequest` replaced, `LeaveStatus` replaced.
- **Perms:** existing `leave:apply`, `leave:approve`. `leave:adjust` for on-behalf.
- **Acceptance:** "Given 1.5 days of casual leave, when an employee applies for 2 days, then the system blocks it or converts the excess to unpaid, as the policy states, and shows which" · Wednesday holiday → 4 days · one debit on retried approval · cancellations · locked period message and HR adjustment · certificate attached vs downloadable · half-day leave + half present → leave 0.5, payable 1.
- **Settings:** P6.4–P6.10, C5. **Open:** PR-2 (G-35), hour-unit leave (G-33).

### 61 Team leave calendar and conflict warnings (module: `attendance`)
- **PRD:** LVE-006 [Config], MGR-001 (calendar strip), W-1 steps 1–2, inbox journey < 10 s median.
- **Backend:** calendar query by `leave:read` scope (employees see "away" only) · `leave_conflict` policy · warning in apply preview and approval detail (never blocks).
- **Frontend:** `/team/calendar`, Team on `/ess/leave`, inbox strip (± 3 days) in `/requests`.
- **Perms:** `leave:read`.
- **Acceptance:** 3 of 8 → warning, still submittable · team of 3 → none · basis switch from its date · employee sees "away", out-of-scope people absent from JSON · pending shown by icon.
- **Settings:** P7.1–P7.4. **Open:** "away" visibility (G-37).

### 62 Loss of pay and locked-period inputs (module: `attendance`)
- **PRD:** LVE-009, AC-10 (snapshot), §6.6 workflow, W-6 step 1, §18 gate, §14 atomic lock.
- **Backend:** LOP per day (absent without cover 1, half-day absence 0.5, unpaid leave its fraction, never from a flag) · ESS pre-lock banner · `TimeInputSnapshot` per employee in the lock transaction (immutable, versioned on re-lock; one job if large) · CSV export with audit row.
- **Frontend:** LOP on day and period summary, ESS banner, export button.
- **DB:** `TimeInputSnapshot`.
- **Perms:** `attendance:read-locked` or `attendance:lock` (export).
- **Integrations:** the pilot's existing payroll tool consumes the CSV until Phase 3.
- **Acceptance:** LOP cases · lock writes one row per active employee, totals match, UPDATE refused · AC-10 snapshot unchanged + adjustment present · re-lock version 2 · manager 403 on CSV · 500 employees all-or-nothing, timed.
- **Open:** leavers in the period (G-26), payroll tool format (G-49).

### 63 Approvals around absence, working-time SLAs (module: none)
- **PRD:** AC-04 (complete), APR-003/004 extensions, §6.2 approver leaves, UF-H, §7 Team Lead "A if delegated", §17 area 6.
- **Backend:** "away" = approved full-day leave (via leave service) · reroute to delegate (not away) → next approver → HR, `approval.reroute` audit, NT-01 · day-start job · disabling a login reroutes in the same transaction · `dueAt` on working days (weekly offs, holidays, full-day leave skipped), calendar hours when `attendance` is off · delegation suggestions.
- **Frontend:** due-date computation shown on the step, delegate suggestions with warnings.
- **Settings:** C5 (`slaHours`), C6, T14.
- **Acceptance:** "Given a request pending approval, when the approver is on leave or has left, then the request routes to the delegate or next approver without manual intervention" (3 cases) · day-start job once · Fri 10:00 + 24 h → Mon 10:00, Tue with a Monday holiday · half day does not reroute · disable reroutes · module off → calendar hours.

### 64 Announcements (module: `core_hr`)
- **PRD:** HRO-004, SSP-001 (announcements).
- **Backend:** `Announcement` (sanitized body subset), `AnnouncementRecipient` resolved at publish (scheduled → job) · reads once · HR Executive audience limited to department.
- **Frontend:** `/announcements`, manage screens with audience count, read tracking, CSV export.
- **DB:** 2 tables.
- **Perms:** new `announcement:manage`.
- **Acceptance:** Pune audience 30 rows, others 404 · read once, "1 of 30" · scheduled publish once · HR Exec wider audience → 400 · script tag stripped · edit keeps reads.
- **Open:** email/push (G-37).

### 65 Policy hub and acknowledgements (module: `core_hr`)
- **PRD:** DOC-005, NT-13, UF-I (basic), NTF-002 (`policy` mandatory), §21 acknowledgement metric, design rule 6.
- **Backend:** `PolicyDocument` (linked policy types), `PolicyDocumentVersion` (never edited), NT-13 at publish (mandatory, normal) and reminders at 3 and 7 days (low), `PolicyAcknowledgement` (unique per version and user, IP, user agent) · Postgres full-text search · only the current version downloadable · links from rule quotes.
- **Frontend:** `/policy-hub`, manage screens, completion report and export, "remind now".
- **DB:** 3 tables + full-text index.
- **Perms:** new `policy_hub:manage`.
- **Acceptance:** 50 recipients, reminders only to non-acknowledgers · one acknowledgement row · v1 banner, no download · search "sick" · outside audience 404 · completion % and export audit · leave block links the current policy.
- **Settings:** C7. **Open:** `ackDueDays` vs fixed reminders (G-36).

### 66 Employee home (module: `ess`)
- **PRD:** SSP-001, SSP-002, §10 wireframe and rules 1, 2, 8, §14 < 2 s.
- **Backend:** `GET /api/ess/home` from the session's employee, sections computed independently with per-section errors.
- **Frontend:** cards: punch · balances (top three) · waiting on others · due from me · announcements · documents requested · (payslip absent until Phase 3). "Waiting on me (n)" for approvers. Cards absent when the module is off or permission is missing.
- **Acceptance:** punch in one tap, leave form in ≤ 3 taps · module off → no cards, no errors · forced section failure → that card only · no other employee's data · first content < 2 s recorded.

### 67 Report library, exports, workforce reports (module: `reports`)
- **PRD:** RPT-001, RPT-003, RPT-A1, RPT-O1, RPT-O2 (basic), UF-K (partial), D-10, §13 privacy 7, §14 export 10k rows < 30 s, refresh lag < 5 min.
- **Backend:** report registry (id, definition, source, calculation, Zod filters, columns with field groups, access, refresh mode) · scope label · export = screen, async above 1,000 rows, `report.export` audit · saved views (private, shareable with a role) · A1 (two labelled headcounts per D-10), O1, O2.
- **Frontend:** `/reports`, report pages showing definition, source, refresh and scope.
- **Perms:** existing `report:view`, `report:export` + each report's data permission.
- **Acceptance:** A1 as-of correctness · scope by role · registry completeness test · export equals screen, 10k < 30 s · saved view privacy · O1 buckets, O2 probations.
- **Open:** D-9, D-10, employment type (G-38). Report IDs not in traceability (G-39).

### 68 Attendance and leave reports, scheduled delivery (module: `reports`)
- **PRD:** RPT-A2, RPT-A3, RPT-L1, RPT-001 (scheduling), AU-13, §15 delivery rule 1, working-days definition, AC-03.
- **Backend:** A2 (live, Payroll locked months only), A3 (materialized daily, denominator from each employee's schedule and holidays), L1 (ledger) · schedules (daily/weekly/monthly, hour) to self or named users/roles · in-app + email **link only**, recipient's own scope, skip and log lost access · type `report.scheduled`.
- **Perms:** new `report:schedule`.
- **Acceptance:** A2 across a mid-month rule change · A3 different denominators · L1 equals ledger · Payroll open month → no rows · schedule link-only, skip logged · `refreshedAt` shown.
- **Settings:** C9. **Open:** `report.scheduled` type (G-37).

### 69 Manager team view and live board (module: `attendance` + others)
- **PRD:** MGR-002, ATT-012, §10 manager dashboard, §6.6 story 2, W-2 step 5, §6.17 acceptance, MGR-003.
- **Backend:** live counts from today's punches and schedules via the evaluator (present, late, not yet punched, absent after cut-off, on leave, weekly off/holiday) · widgets: approvals by age, upcoming leave 7 days, overdue tasks, probation/confirmations 30 days, items to review, advisory notes.
- **Frontend:** `/team` → Today, `/attendance/today` (HR), refresh every minute and on focus.
- **Acceptance:** "Given a manager with no salary permission, when they open a team member's profile, then salary and bank sections are absent, not merely hidden by styling" · cut-off example 13:30 · counts equal lists · scope · neutral advisory wording · 500 employees < 2 s.

### 70 HR dashboard (module: none)
- **PRD:** §10 HR dashboard and widgets, design rule 1, §14 < 2 s, RPT-A1/A3 sources, RPT-003, UF-K (partial).
- **Backend:** one aggregated request, per-widget errors, definitions and refresh time.
- **Frontend:** four counters → pre-filtered lists, two charts (Recharts, pinned; data-table alternative), today's exceptions table, incomplete profiles, probations ending.
- **Acceptance:** counters equal lists · HR Exec department scope · attendance off → attendance widgets absent · chart accessibility · < 2 s on 500 employees · one widget failing leaves the others.

### 71 Mobile shell, PWA, accessibility (module: none)
- **PRD:** SSP-003, AC-07, §10 navigation and rules 2, 5, 7, §14 PWA and WCAG 2.2 AA, A-4, offline punch (client), §17 e2e, §18 testing.
- **Frontend:** bottom bar (Home, Leave, Requests, Profile, More), tables → cards below 640 px (listed screens), manifest + icons, service worker caching the app shell only, IndexedDB offline punch queue with the idempotency key.
- **Tooling:** Playwright (pinned), `npm run test:e2e` (5 journeys × desktop and 360 × 740), axe on every Phase 2 route, `context/a11y-phase2.md`, timed journeys (leave < 30 s, inbox median < 10 s).
- **Acceptance:** "Given a phone with a 360 px wide screen, when an employee performs punch, leave application and payslip view, then each completes without horizontal scrolling" (payslip in Phase 3) · offline → one row · zero serious axe violations · installable, no API JSON cached.

### 72 Effective-dated org changes, bulk employment changes (module: `core_hr`)
- **PRD:** HRO-001 (complete), HRO-005 (bulk status change), §6.5 locked-period exception, PLT-001, two todos.
- **Backend:** `OrgUnitChange` (rename, move branch to entity, deactivate, reactivate) applied by the daily job · branch move → transfer events for every active employee in the same transaction · entity deactivation with active branches refused · bulk change (one change type, preview with warnings, events via spec 35, batch audit) · undo (cancel a future batch; reverse within 24 h unless blocked).
- **Frontend:** org editor "as of a date", upcoming changes, `/core-hr/bulk`.
- **DB:** `OrgUnitChange`, bulk batch table.
- **Perms:** existing `org:manage`, `employee:write`.
- **Acceptance:** rename as-of in RPT-A1 · branch move 25 transfers, locked date refused or moved · deactivation refused listing branches · 30-employee bulk transfer · undo rules · HR Exec scope.

### 73 Biometric punch connector *(optional)* (module: `attendance`)
- **PRD:** ATT-011 (P2, in §18 Phase 2), §12 devices row, R-07, Q-1, §17 area 5.
- **Backend:** `PunchConnector` adapters, in order: file import (always) → ADMS push `/iclock/*` (only if devices push; capture a real payload first; serial via `normalizeSerialNumber()`; unknown serial counted and rate-limited; optional IP allowlist) → gateway pull (secrets store) · dedup on `(deviceId, deviceLogId)` or `(deviceId, deviceUserId, punchedAt)` · device clock flagged by tolerance · unknown device users kept · locked-date punches stored and listed for HR.
- **Frontend:** `/attendance/devices` → Import punches (preview).
- **Perms:** existing `device:map-users`.
- **Integrations:** device vendor export, ADMS, vendor gateway.
- **Acceptance:** 500/20 dup/5 unknown → 480 stored, re-import 0 · push dedup, unknown serial refused · IST local → UTC · allowlist · locked date listed · DB immutability.
- **Settings:** T13, C10. **Decision:** Q-1 (G-41).

### 74 Device user mapping and health *(optional)* (module: `attendance`)
- **PRD:** ATT-011 (mapping), §12 offline flag and failure handling, NT-24, AC-06, §6.6 merge.
- **Backend:** `DeviceUserMap` effective-dated (or tenant-wide by employee code) · unmapped list · mapping enqueues processing · online/offline from `lastSeenAt`, NT-24 once per outage · pull failures → retries, dead letter, NT-24 · outage blocks nothing else.
- **Acceptance:** "Given an integration outage, when core HR actions are performed, then they succeed and the dependent step shows as pending with a retry" · mapping processes open days · NT-24 once per outage · two devices within a minute → one punch.
- **Settings:** T12, EMP11.

### 75 SSO *(optional)* (module: none)
- **PRD:** PLT-010 (P2), §12 identity provider row, secrets rule, §13 authentication, PLT-002.
- **Backend:** OIDC first (SAML only if required), encrypted secrets, certificate rotation, domain routing, assertion checks, match existing active user by verified email (no account creation), audit `auth.sso_login`/`auth.sso_failed`, "SSO required" with fallback list, MFA still required unless the provider is trusted and the claim is present, group claims recorded only.
- **Acceptance:** login → session + audit · tampered or replayed assertions refused · unknown or disabled user refused · SSO-required fallback · TOTP after SSO · group claims grant nothing · secret never returned, certificate error → NT-24.
- **Settings:** T15–T20. **Decisions:** SSO demand (G-42), MFA claim and group claims (G-37).

### 76 Phase 2 gate
- **PRD:** §18 Phase 2 completion, §17 release gates, test levels, areas 2–6, AC-01…04, 06, 07, 08, 10, D-8, §13 threat model, §14 NFRs and module boundaries, §17 UAT.
- **Work:** edge-case suite · ledger property and year-end tests in CI · authorization matrix extended with every Phase 2 key · cross-tenant sweep over new routes and jobs · workflow-engine tests · named AC tests · **domain-expert sign-off** · performance with pilot volumes · axe and **≥ 5 employees + 2 managers** usability sessions · `threat-model-phase2.md` and `security-review` · module-boundary lint rule · **one full pilot attendance period with the lock, the inputs export and customer UAT sign-off** · rollback plans and a restore rehearsal · docs reconciled (traceability, overview, standards, CLAUDE.md, superseding 16–20).

## 4. PRD ID mapping

The PRD ID → spec mapping is kept in [features/phase-2/README.md → PRD coverage](features/phase-2/README.md#prd-coverage) and per-row in [prd-traceability.md](prd-traceability.md). This analysis checked them against the specs and found:

- **Consistent:** every ATT, LVE, SSP, MGR, HRO, ONB, TSK-006, DOC-005, NTF, PLT-010, NT-07/08/09/11/13/19/21/24, AU-01/02/03/07/12/13 and AC row named in a spec's "Implements" line has a matching "planned NN" in traceability.
- **Missing rows:** RPT-A1, RPT-A2, RPT-A3, RPT-L1, RPT-O1, RPT-O2 (§15 catalogue) have no row in `prd-traceability.md`. Spec 76 §14 needs "every Phase 2 ID Done, Partial or Deferred". See G-39.
- **Inconsistent row:** TSK-001 (P2) says "planned 46", but spec 46 builds only TSK-006 and says TSK-001 is P2 and not built. See G-40.
- **Planned elsewhere, P2 in the PRD but in Phase 2:** NT-08, NT-11, NT-19 (P2 in §16, needed by P1 specs), ATT-011 (P2, optional), PLT-010 (P2, optional).
- **Deliberately not in Phase 2:** ATT-005, ATT-009, ATT-010, ATT-013, LVE-008, LVE-010, LVE-011, ONB-003/004/005/007/008/010/011, ONB-009 (Phase 3), TSK-001…005, RPT-002, RPT-A4, NT-10, NTF-004, AC-05, AC-09. See README "Not in Phase 2".

## 5. Prioritisation (step 11)

| Class | Meaning | Items |
|---|---|---|
| **P0: essential before implementation** | Without these, Phase 2 cannot start without breaking the PRD's gate rule or the policy-first principle | Phase 1 gate accepted and 40–43 merged (G-01, G-02) · D-2 pilot named **or** P2K-1 stand-in signed (G-03) · decision on starting 45–47 before the intake ends (G-04) · placeholder-defaults strategy (G-05) · probation/confirmation meaning (G-08) · the client documents marked "Before Phase 2" in the [client requirements](phase-2-client-policy-requirements.md) |
| **P1: required for a feature** | Must be settled before the named spec starts | Every "B" item in [gaps and decisions](phase-2-gaps-and-decisions.md) · the per-feature documents and questionnaire sections · all 29 non-optional specs (45–72, 76) |
| **P2: optional or deferred** | Built only on demand, or later phases | Specs 73–75 (only if 44 records the need) · the "C" items in gaps · suggested enhancements E-1…E-10 and PR-1…PR-4 |

### Recommended implementation sequence

The approved order in `features/phase-2/README.md` already follows the dependencies. **This analysis keeps it unchanged.** It only marks where client input gates each step:

| Step | Specs | Can start when | Client input needed first |
|---|---|---|---|
| 0 | 42 (accept), 44 | Now | D-2 pilot, document intake |
| 1 | **45** | Phase 1 accepted, 40–43 merged, G-04 decided, priorities signed (G-06) | None (policy-free) |
| 2 (parallel) | 46, 47 | After 45 or beside it | Onboarding checklist, probation, notice periods, resignation approvers |
| 2 (parallel) | 48 → 49 → 50 | Beside 46–47 | Locations, holiday lists, shifts, weekly offs, attendance rules |
| 3 | 51 → 52 → 53 → 54 → 55 → 56 | In order | Punch method, location/counsel (52), regularization, cut-off and lock |
| 4 | 57 → 58 → 59 → 60 → 61 → 62 | After 56 (days, holidays and locks come from attendance) | Leave policy, opening balances, payroll input format (62) |
| 5 | 63 | After 60 | Approver SLAs |
| 6 (parallel) | 64 → 65 | Any time after 50 and 36 | Policy documents for the hub |
| 7 | 66, 67 → 68, 69 → 70, 71, 72 | Per dependencies (72 after 56) | D-9, D-10 (67) |
| 8 (optional) | 73 → 74, 75 | Any time after their dependencies, **only if 44 records the need** | Q-1 devices, SSO demand |
| 9 | 76 | All built specs merged | Pilot month, domain expert, UAT users, volumes (D-8) |

**One justified observation (not a reorder):** spec 47 does not list 44 as a dependency, yet its notice defaults come from the intake (document D7). Spec 48 and 46 do list 44. This file treats 47 as gated by D7 like 46 is by D8/D10. See G-48.

## 6. Validation of this analysis (step 12)

| # | Check | Result |
|---|---|---|
| 1 | All 33 specifications reviewed | Yes. 44–76 read in full, plus the Phase 2 README, `phase-2-policy-coverage.md`, `pilot.md`, the Phase 2 section of `decisions-made.md`, `todos.md`, `current-feature.md`, `spec-42-progress.md`, PRD §6.6, §6.7, §13, §15, §16, §18, §20 and the schema |
| 2 | Relevant PRD IDs mapped | Yes (§4). Gaps: six report IDs missing from traceability (G-39), one stale TSK-001 row (G-40) |
| 3 | Every configurable policy included | Yes. 120 items in the settings inventory, each tied to a spec. Settings a spec refers to but does not define are listed as gaps (G-29) |
| 4 | Fixed rules separated from settings | Yes. Inventory §9 (safeguards) and §10 (fixed rules F-1…F-34) |
| 5 | Client requirements not mixed with demo values | Yes. No client value appears anywhere. Test data in [test-data requirements](phase-2-test-data-requirements.md) is labelled synthetic and comes from the specs' own test cases |
| 6 | Open decisions remain open | Yes. Nothing was decided. `decisions-made.md` was not edited. Proposed resolutions in the gaps file are labelled "proposal" |
| 7 | Phase 1 architecture preserved | Yes. No change proposed to tenant scoping, RLS, guards, policy framework, approval engine, jobs or notify. The two engine extensions (`publishPermission`, `approvePermission`) are already in the approved specs |
| 8 | Deferred Phase 2 functionality not silently added | Yes. Overtime, comp-off, sandwich leave, selfie, field attendance, LVE-010 and the P2 lifecycle items stay deferred. Enhancements are listed as **not approved** |

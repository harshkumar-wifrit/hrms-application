# HRMS development roadmap (analysis only, no implementation authorised)

Companion to prd-traceability-matrix.md in this folder. Order follows PRD section 18 dependencies and completes existing partial implementations before building new ones.

Each entry lists: PRD IDs, existing implementation, missing functionality, backend, frontend, database, tests, dependencies, acceptance criteria.

## Wave 0: production blockers and hardening (no new product features)

**W0-1 Document downloads in production**
- IDs: DOC-001, §13-SEC-7, §12-2
- Existing: S3 storage, signed download links, scan job, quarantine logic
- Missing: production virus scanner (virus-scanner.ts refuses production); S3 bucket policy and encryption as code, currently docs only (context/coding-standards.md:144)
- Backend: production scanner adapter; infrastructure config for bucket policy
- Frontend: none
- Database: none
- Tests: scanner adapter test; download-after-clean test
- Dependencies: scanner vendor choice (recorded deploy blocker in context/decisions-made.md)
- Acceptance: a clean upload downloads in production settings; an infected or unscannable upload never does

**W0-2 Seed and secrets hygiene**
- IDs: §17-DATA, §13-SEC-6, OBJ-6
- Existing: prisma/seed.ts; env validation in apps/api/src/lib/env.ts
- Missing: seed has no NODE_ENV guard and a hard-coded demo password; JWT_REFRESH_SECRET is used only for link tokens (misleading name); JWT and field-encryption keys validated only as non-empty
- Backend: refuse seed in production; minimum length for secrets; document or rename JWT_REFRESH_SECRET
- Frontend: none
- Database: none
- Tests: env validation tests; seed refusal test
- Dependencies: none
- Acceptance: production seed refused; short secrets rejected at startup

**W0-3 CI and shared rate limits**
- IDs: §14-TEST-1, §13-DEV, §12-20, §14-CICD-1
- Existing: 1,301 API unit tests and 126 web tests (both passed in review); 22 integration suites (not run in review); lint and typecheck scripts
- Missing: CI pipeline (no .github directory); rate limits held in process memory per instance
- Backend: shared rate-limit store; CI job for unit, integration (embedded Postgres), lint, typecheck, build
- Frontend: none
- Database: none
- Tests: integration suite green in CI
- Dependencies: none
- Acceptance: every merge runs all suites; limits hold across two API instances

**W0-4 Known defects found in review**
- IDs: PLT-004 (RULE-1), §11-41
- Existing: settings page shows the Security tab to every user (settings-page.tsx:59), but its data call needs settings:manage (settings/routes.ts:156-161)
- Missing: tab gating; lockout counter not incremented on wrong codes at disable and recovery-code routes; audit.ts header overstates the runtime guard; tenants/service.ts comment contradicts User.employeeId being optional
- Backend: align gate; count proof failures toward lockout
- Frontend: hide the Security tab without permission
- Database: none
- Tests: permission-gated tab test; lockout on proof failure
- Dependencies: none
- Acceptance: a user without settings:manage never sees the Security tab or its error

## Wave 1: finish Phase 1 foundation

**W1-1 Approval engine: configuration and first production consumer**
- IDs: APR-001, APR-002, APR-004, APR-005, HRO-003, UF-H, AU04, NT-01 to NT-04, AC-04, OBJ-4
- Existing: engine, routing, SLA scan, delegation, DB immutability triggers, approvals API (inbox, mine, decide, delegations)
- Missing: Spec 39 (shared schemas only, uncommitted on branch harsh); chain draft, preview, publish, rollback routes and service; first production source type; SLA thresholds per chain; routing-path preview; fallback is HR as PRD APR-004 says, but code adds Super Admin (a deviation to log)
- Backend: Spec 39 service reusing publishApprovalChain (lib/approvals/chains.ts:55); register a production source type
- Frontend: basic chain form (HRO-003 P1); inbox and decision screens (MGR-001, SSP-002)
- Database: none beyond existing ApprovalChain; log the Super Admin fallback as a decision
- Tests: Spec 39 preview and publish tests; end-to-end request through inbox
- Dependencies: Spec 38 (done); first consumer needs W1-2 or a Phase 2 request type
- Acceptance: a configured chain previews its path; a submitted request reaches the inbox; every decision and reroute appears in history; no step approves automatically

**W1-2 Employee self-service and profile edits through approval**
- IDs: EMP-004, SSP-001, MGR-001, PLT-008 (HR notice)
- Existing: employee record sections; invite flow; ESS placeholder page
- Missing: ESS home; self-service edits; approval source type for sensitive fields; bank change approval (BankAccount.pending is never written)
- Backend: self-service endpoints under withTenantSession that submit to approvals
- Frontend: ESS home and profile edit with status
- Database: use BankAccount.pending; no new models expected
- Tests: employee cannot edit another record; sensitive edit stays pending until approved
- Dependencies: W1-1; spec 40 scope
- Acceptance: old bank value stays active until HR approves (PRD section 6.5 acceptance)

**W1-3 Notifications for Phase 1 flows**
- IDs: NTF-001, NT-13, NT-21 (Phase 1 events only), NTF-003 deferred
- Existing: 8 of 26 types; preferences; delivery log and retry
- Missing: templates for Phase 1 events; quiet-hours enforcement (fields stored, never read); free-text fields (reason, change summary) pass through without a salary-pattern check
- Backend: add types; salary-pattern check on free text
- Frontend: preferences per type
- Database: none
- Tests: salary-pattern rejection in free text
- Dependencies: W1-1, W1-2
- Acceptance: each Phase 1 event produces in-app and email per preferences; mandatory categories stay on

**W1-4 Bulk import and export with preview**
- IDs: PLT-009, AC-08, HRO-005, §17-HR-7
- Existing: audit export (streamed, capped at 50,000 rows)
- Missing: import pipeline, validation preview, error file, commit on confirm; employee export
- Backend: import jobs with validation; all-or-nothing or partial by admin choice
- Frontend: upload, preview with a reason per row, confirm
- Database: import batch record (new)
- Tests: invalid rows, duplicates, encoding; reconciliation report
- Dependencies: W1-2 (stable record model); spec 41
- Acceptance: AC-08 holds; partial import lists every skipped row with its reason

**W1-5 Data-model decisions before Phase 2 and 3**
- IDs: §11-10, §11-13 (CONFLICT), §11-18, PLT-001, D-4, D-6, D-9, D-10
- Existing: nullable department, designation and branch on Employee; LeaveBalance stores entitled and used
- Missing: decisions recorded in the decisions log with PRD IDs and sign-off; ledger-derived leave balance; official email uniqueness
- Backend: expand-then-contract migrations (§14-MIG-1)
- Frontend: none
- Database: LeaveBalance replaced by a ledger (W2-4); uniqueness per decision
- Tests: migration tests; uniqueness test
- Dependencies: PRD owner sign-off (PRD section 20)
- Acceptance: each decision recorded and signed off before the dependent wave starts

**W1-6 Scheduled compliance jobs**
- IDs: AU-12, §13-PRV-5, RULE-7, AU-16, §14-REC-1
- Existing: job queue, scheduler, per-tenant schedules; access review page
- Missing: retention and anonymisation job (dry run first); quarterly access-review reminder handler; backup verification job
- Backend: register handlers
- Frontend: admin view of dry-run report
- Database: none
- Tests: dry-run report; idempotent reruns
- Dependencies: D-6 retention table
- Acceptance: a dry run lists what would be anonymised; a scheduled run logs counts

**W1-7 Directory and duplicate-check hardening**
- IDs: EMP-003, EMP-006, §11-18
- Existing: directory with search; duplicate check on email at create; statutory hash uniqueness
- Missing: paging for the as-of listing (loads all employees into memory); phone and identity duplicate check at create; official email uniqueness
- Backend: keyset paging; duplicate check on create
- Frontend: duplicate warning on phone
- Database: uniqueness per W1-5
- Tests: paging; duplicate phone at create
- Dependencies: W1-5
- Acceptance: directory pages through a 10,000-row tenant; duplicate phone warns at create

## Wave 2: Phase 2 attendance, leave, self-service

**W2-1 Attendance foundation**
- IDs: ATT-002, ATT-003, LVE-007, §11-4 (shift roster, holiday calendar)
- Existing: Shift (one default row); PolicyVersion framework
- Missing: attendance policy type; shift master and roster; holiday calendars
- Backend: policy type registration; roster service
- Frontend: shift and holiday screens
- Database: shift roster and holiday calendar models (new)
- Tests: policy resolution by date (AC-03); bulk roster assignment
- Dependencies: W1-5
- Acceptance: a late-mark rule for one branch changes without a code release (PRD section 6.6 story)

**W2-2 Punch ingestion, processing and regularization**
- IDs: ATT-001, ATT-004, ATT-006, ATT-007, ATT-008, AU01, NT-07, NT-08, W-2
- Existing: PunchLog and AttendanceDay tables; approval engine
- Missing: punch API with server timestamps; geofence fields; break handling; nightly processing job; regularization request type
- Backend: punch endpoints; processing job; regularization through the approval engine
- Frontend: punch card; regularization form; manager approvals
- Database: branch geofence fields; punch location fields
- Tests: midnight shifts, duplicate punches, offline sync, geofence boundary (§17-HR-5)
- Dependencies: W2-1, W1-1
- Acceptance: a 09:42 punch on a 09:30 shift with 10 minutes grace shows late, with the rule and minutes visible

**W2-3 Attendance lock**
- IDs: ATT-014, PLT-007, AC-10 (attendance part), NT-09
- Existing: PeriodLock table (kind attendance); no enforcement
- Missing: lock checks on punch, regularization and processing; HR override with reason
- Backend: lock checks; override endpoint
- Frontend: lock status and override
- Database: none beyond PeriodLock
- Tests: locked day rejected; override logged
- Dependencies: W2-2
- Acceptance: regularization for a locked day is refused with a message to request an HR override

**W2-4 Leave ledger, types, accrual and requests**
- IDs: LVE-001 to LVE-006, LVE-004, AU02, AU03, W-1, NT-10, NT-11
- Existing: LeaveRequest and LeaveBalance tables (LeaveBalance conflicts with the ledger rule)
- Missing: leave types; accrual; carry-forward; ledger; requests through the approval engine; team calendar
- Backend: ledger service (balance computed from ledger); accrual and year-end jobs with idempotency keys; leave request type
- Frontend: apply, ledger view, team calendar
- Database: leave ledger with idempotency key (replaces LeaveBalance)
- Tests: balance equals ledger; accrual idempotency; year-end matches simulation (§17-HR-2)
- Dependencies: W1-5, W1-1, W2-1
- Acceptance: 1.5 days balance with a 2-day request blocks or converts per policy and shows which

**W2-5 Phase 2 reports and manager views**
- IDs: MGR-002, ATT-012, RPT-001, RPT-003, RPT-A1, RPT-A2, RPT-A3, RPT-L1, RPT-O1, RPT-O2, SSP-001
- Existing: employment events; approval inbox API; document reminders
- Missing: team view; live attendance dashboard; report framework that states definition and refresh; standard reports
- Backend: report framework; team queries on live reporting lines
- Frontend: team view; dashboard; report pages
- Database: none new
- Tests: definition shown with each report; scope respected
- Dependencies: W2-2, W2-4; decisions D-9 and D-10
- Acceptance: a manager sees only the reporting chain; each report states its definition and refresh time

**W2-6 Biometric import (decision required)**
- IDs: ATT-011, §12-4
- Existing: Device, DeviceUserMap, PunchLog tables; platform device registry; empty iclock directory
- Missing: receiver; idempotent import
- Note: CLAUDE.md records specs 16 to 20 as paused (decision PRD-1), while PRD places biometric import in Phase 2 as optional. Resolve with the owner before work starts.
- Acceptance: depends on the decision

## Wave 3: Phase 3 payroll, expenses, statutory

**W3-1 Salary model and compensation**
- IDs: PLT-005 (salary group), §11-31, PAY-001, PAY-002, AC-02
- Missing: salary structure and compensation record; salary data; audit on salary change
- Database: effective-dated compensation record (new)
- Tests: salary absent (not hidden) for a manager without field permission
- Dependencies: W1-5
- Acceptance: salary absent from a manager's response without the field permission

**W3-2 Payroll run, variance, maker-checker, lock**
- IDs: PAY-003 to PAY-007, AC-05, AC-10, OBJ-3, W-6, D-4, D-5, §17-HR-1
- Existing: PeriodLock (kind payroll); segregation-of-duties patterns; approval engine
- Missing: pay periods and groups; draft run reading locked attendance and leave; variance report; maker-checker on the run; lock; adjustments
- Backend: run engine; variance; approval source type for run; lock
- Frontend: run workspace
- Database: pay period, run, payslip line (unique per run, employee and component)
- Tests: fixed-input case library (§17-HR-1); preparer refused; 500-employee draft within 5 minutes (§14-PERF-4)
- Dependencies: W2-3, W2-4, W3-1; decisions D-4 and D-5
- Acceptance: lock is atomic; locked amounts do not change when attendance changes

**W3-3 Statutory rule-set registry and India rules**
- IDs: STA-001 to STA-010, §13-CTRY, §13-LEG-1 to LEG-4
- Missing: effective-dated rule-set model with jurisdiction, source and approver; PF, ESI, PT, TDS, LWF and gratuity rules; returns and pre-lock checklist
- Database: statutory rule set and version (new)
- Tests: compliance review per release (§17-GATE-3)
- Dependencies: payroll compliance professional and counsel (A-5)
- Acceptance: March uses the older rule version and April the new one (PRD section 6.9)

**W3-4 Payslips, bank files, publish**
- IDs: PAY-008 to PAY-011, NT-14 to NT-16, UFM, §12-5
- Missing: payslip PDF; publish date; bank file formats (open question Q-4); settlement inputs
- Tests: payslip shows days, daily rate and deduction (PRD section 6.8 acceptance)
- Dependencies: W3-2, W3-3; Q-4

**W3-5 Expenses and loans**
- IDs: EXP-001 to EXP-009, AU-11, NT-17, W-3, RPT-P5
- Missing: claim model; receipts (can reuse DocumentType); policy checks; duplicate detection; approvals; payroll link; loans
- Backend: expense source type on the approval engine
- Frontend: claim form; approvals; status
- Tests: duplicate warning shown to approver; loan installment deducted
- Dependencies: W1-1, W3-2

**W3-6 Letters and policy acknowledgements**
- IDs: DOC-003, DOC-004, DOC-005, NT-13, KPI-ENG-1
- Missing: letter templates with versions and PDF snapshots; employee checklist; policy acknowledgement tracking
- Database: letter template and version; acknowledgement table (new)
- Tests: snapshot is read-only; acknowledgement completion
- Dependencies: W1-5

## Wave 4: Phase 4 talent and operations

**W4-1 Shared task engine (build once)**
- IDs: TSK-001 to TSK-006, ONB-003, AU07, AU08, AST-003, NT-19, NT-22
- Missing: task model; dependencies; reminders; generated tasks from other modules
- Dependencies: W1-3
- Acceptance: a task with an open dependency cannot be completed and names the blocker

**W4-2 Onboarding and exit**
- IDs: ONB-001, ONB-002, ONB-004 to ONB-011, AU-09, NT-21, W-5
- Existing: employee create and invite; exit employment event; reroute on exit
- Dependencies: W4-1, W3-2, W3-4, W1-1, W3-6
- Acceptance: 60-day notice from 1 March gives 30 April and creates one clearance task per owner

**W4-3 Recruitment**
- IDs: REC-001 to REC-010, NT-20, RPT-R1 to RPT-R3, KPI-HIRE-1
- Dependencies: decision D-7; W1-1; W4-2 for conversion
- Acceptance: an accepted offer converts once with prefilled data (PRD section 6.11)

**W4-4 Assets, performance, service desk, engagement**
- IDs: AST-001 to AST-007, EMP-008, PRF-001 to PRF-010, SVC-001 to SVC-005, HRO-004, HRO-006, ENG-001, ENG-003, ENG-004, §13-LEG-5
- Dependencies: W4-1, W1-3
- Acceptance: an asset holder can acknowledge; restricted cases are invisible to everyone except named handlers

## Wave 5: Phase 5 automation, analytics, assistant

**W5-1 Workflow studio and smart approvals**
- IDs: APR-007, APR-008, AUT-001, AU-15, UF-B, UF-E
- Dependencies: W1-1, W4-1; event stream
- Acceptance: test mode runs with side effects off; loop limit enforced

**W5-2 Anomaly detection and data quality**
- IDs: ATT-013, UF-C, NT-25, AU-10, UFN, RPT-O6
- Dependencies: six months of operational data (Phase 5 gate)
- Acceptance: each alert shows its evidence and never applies a penalty (AC-09)

**W5-3 Assistant and policy search**
- IDs: AI-001, AI-002, UF-A, UF-I (search), §12-13, §14-ARCH-9, §14-ARCH-10, KPI-SVC-2
- Dependencies: policy hub with acknowledgements (W3-6); read APIs
- Acceptance: answers cite sources; red-team permission tests pass

**W5-4 Advanced reports, scorecard, planning, learning**
- IDs: RPT-002, RPT-A4, RPT-P4, RPT-H1 to RPT-H4, RPT-O3 to RPT-O5, UF-D, UF-G (defer), WFP-001, UF-J, LND-001 to LND-004, ENG-002, §15 delivery rules
- Acceptance: aggregates suppressed below five; scheduled reports send secure links only

## Wave 6: Phase 6 SaaS, integrations, mobile, expansion

**W6-1 Public API, webhooks, sandbox**
- IDs: §12-16, §12-17, §12-18, §12-21, §12-23
- Missing: versioned path; API tokens with scopes; webhook model with signing and delivery log; sandbox tenant
- Dependencies: W0-3; stable permissions

**W6-2 Mobile PWA and SSO**
- IDs: §14-ARCH-3, SSP-003, AC-07, §10-NAV-1, PLT-010, §12-3
- Acceptance: 360 px usability tests pass; IdP login with local fallback for admins

**W6-3 Operations for SaaS**
- IDs: §13-MON, §13-PEN, §13-IR, §13-PRV-1 to PRV-8, §13-LEG-6, §13-LEG-8, §14-OBS-1, §14-OBS-2, §14-REC-1 to REC-2, §14-AVAIL-1, §17-GATE-5, §17-GATE-6
- Acceptance: DR drill meets the 15-minute RPO and 4-hour RTO

## Recommended implementation order (summary)

1. Wave 0 blockers: download scanner, seed guard, CI with integration suites, shared rate limits, known defects.
2. Wave 1 foundation: Spec 39 with a first real approval consumer; self-service; Phase 1 notifications; bulk import; data-model decisions; scheduled compliance jobs.
3. Wave 2 attendance, then the leave ledger (replacing LeaveBalance), then Phase 2 reports and manager views.
4. Wave 3 payroll, in this order: salary model, run with maker-checker and lock, statutory registry, payslips and bank files; then expenses, loans and letters.
5. Wave 4: shared task engine first, then onboarding and exit, recruitment, assets, performance and service desk.
6. Wave 5: studio, anomaly detection, assistant, advanced analytics.
7. Wave 6: public API, mobile PWA, SSO, SaaS operations.

Decisions to close before the dependent wave: D-4 and D-5 before W3-2; D-6 before W1-6 and W3; D-7 before W4-3; D-9 and D-10 before W2-5; D-12 before any selfie or location work; PRD-1 (biometric pause) before W2-6.

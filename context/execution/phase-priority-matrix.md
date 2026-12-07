# Phase 1 completion, Phase 2 inventory, priority matrix and sprint plan

Prepared 23 Nov 2026. Sources: the PRD supplied on 23 Nov (authoritative), context/features/39 to 42, context/features/phase-2/44 to 76, the verified status in prd-traceability-authoritative.md and progress-tracker.csv. Priorities are the PRD's own (P0, P1, P2, P3); a row with no PRD priority is UNCLASSIFIED and is not given one here.

Effort figures are a size proxy only: S = spec under 45 lines, M = 46 to 55 lines, L = 56 lines or more. Replace with measured velocity after Sprint 2.

Decisions in this document are PROPOSED for the product owner. Only Phase 1 items with clear PRD priority are marked for implementation now.

---

## Report 1 - Phase 1 completion status

Phase 1 is specs 21 to 42 (features/README.md). Verified against source on 23 Nov:

| Spec | Name | Status | Evidence |
|---|---|---|---|
| 21 to 38 | Rename, test harness, RLS, org, roles, field protection, audit v2, jobs, notifications, auth hardening, MFA, policy versioning, employee record v2, employment history, documents, approval engine core, approval delegation and SLA | MERGED (git log, origin/main) | Commits through cfbfb99 (spec 38) |
| 43 | OpenAPI description | MERGED | 6c1364c |
| **39** | Approval chain configuration (basic builder and preview) | **IN PROGRESS, schemas only, uncommitted** | packages/shared/src/approvals.ts (+133 lines, 17 exports). No routes, service, screen or tests. |
| **40** | Requests inbox and self-service profile changes | **NOT STARTED** | No /requests route; no profile_change approval source; BankAccount.pending never written; inbox API exists with no UI |
| **41** | Bulk import and export | **NOT STARTED** | No import or employee-export route; only audit export exists |
| **42** | Phase 1 gate | **NOT STARTED** (work items partly exist) | See below |

So exactly three feature specs remain (39, 40, 41), plus the gate (42). This confirms the estimate.

Dependencies (verified against each spec's Depends-on line):
- 39 depends on 38: met.
- 40 depends on 39 and 34: 34 met; 39 not met.
- 41 depends on 34, 35 and 29: all met. 41 can run in parallel with 39.
- 42 depends on 22 to 41: blocked until 39, 40 and 41 are done.

Gate 42 criteria and what exists:

| Gate item | Status |
|---|---|
| Authorization matrix tests (section 1) | PARTIAL. prd-role-matrix.fixture.ts exists; it compares the set of role codes, not cell-by-cell. Also context/execution decision needed: the fixture was transcribed from the repo PRD copy. |
| Audit completeness check (section 2) | MISSING |
| Performance baseline (section 3) | MISSING (no script, no context/perf-baseline.md) |
| CI pipeline (section 4) | PARTIAL. .github/workflows/ci.yml added 23 Nov (not yet run). Dependency audit and secret scanning not yet added. |
| Security review and threat model (section 5) | MISSING (no context/threat-model-phase1.md) |
| Data and import acceptance (section 6) | MISSING (depends on 41) |
| Documents reconciled (section 7) | MISSING. Existing context/prd-traceability.md still shows the old 225-ID count. |

Conclusion: the gate can be satisfied in about one sprint after 39, 40 and 41 are done, provided section 7's document reconciliation is approved first (decision in decision-proposals.md, Proposal 5).

---

## Report 2 - Complete Phase 2 inventory

All 33 specs in context/features/phase-2/. Status: NOT STARTED for every spec (none in git history). Dependencies are on Phase 1 unless listed.

| No. | Spec | Name | PRD IDs (primary) | PRD phase | PRD priority of primary IDs | Depends on | Size |
|---|---|---|---|---|---|---|---|
| 44 | phase-2-kickoff | Pilot policy intake and open decisions | D-2, D-8, D-9, D-10, D-12, Q-1, Q-2 | 2 | decisions (no priority) | 42 | M |
| 45 | notifications-v2 | Digest, quiet hours, template editor | NTF-003, NTF-001 | 2 | P1, P0 | 30, 44 | L |
| 46 | onboarding-checklist | Joining form, templates, module tasks | ONB-001, ONB-002, AU07, TSK-006 | 2 (basic checklist P1) | P1, P1, P1, P1 | 34, 35, 36, 30, 29, 44 | L |
| 47 | resignation | Resignation and notice | ONB-006, NT-21 | 2 | P1, P1 | 35, 37, 38, 33, 30 | L |
| 48 | holiday-calendars | Holiday calendars per branch | LVE-007 | 2 | P1 | 24, 33, 35, 44 | M |
| 49 | shifts-roster | Shift master and roster | ATT-003 | 2 | P1 | 48, 33, 35 | M |
| 50 | attendance-rules | Attendance policy and day evaluator | ATT-002, ATT-006 | 2 | P1, P1 | 49, 33 | M |
| 51 | punch-web-mobile | Clock in and out, web and mobile | ATT-001, ATT-006 | 2 | P1, P1 | 50, 23, 28 | M |
| 52 | geofencing | Geofencing and punch review | ATT-004 | 2 | P1 | 51, 24, 44 | L |
| 53 | attendance-processing | Day processing and missing-punch notices | ATT-007, AU01, NT-07 | 2 | P1, P1, P1 | 50, 51, 48, 29, 30 | M |
| 54 | regularization | Attendance regularization | ATT-008, NT-08, MGR-001 | 2 | P1, P2, P1 | 53, 37, 38, 36, 52 | M |
| 55 | attendance-register | Register, my attendance, HR corrections | ATT-007, UF-O | 2 | P1, P2 | 53, 54, 52 | M |
| 56 | attendance-lock | Lock, override, post-lock adjustments | ATT-014, NT-09 | 2 | P1, P1 | 55, 54, 50, 33 | M |
| 57 | leave-types-policy | Leave types and policy | LVE-001, LVE-002, LVE-003 | 2 | P1, P1, P1 | 48, 50, 33, 44 | M |
| 58 | leave-ledger | Ledger, balances, adjustments | LVE-005 | 2 | P1 | 57, 41, 28 | L |
| 59 | leave-accrual-year-end | Accrual, carry-forward, expiry | LVE-002, LVE-003, AU02, AU03, NT-11 | 2 | P1, P1, P1, P1, P2 | 58, 46, 35, 29, 30 | M |
| 60 | leave-apply-approval | Apply, approve, cancel | LVE-004, NT-01, NT-04 | 2 | P1, P0, P0 | 58, 57, 49, 48, 53, 56, 37, 38, 36 | L |
| 61 | team-leave-calendar | Team leave calendar and conflicts | LVE-006, MGR-001 | 2 | P1, P1 | 60, 40, 48 | S |
| 62 | lop-period-inputs | Loss of pay and locked inputs for payroll | LVE-009, AC-10 | 2 | P1, UNCLASSIFIED | 56, 60, 53 | S |
| 63 | approvals-absence-routing | Absence-aware routing and working-time SLAs | AC-04, APR-003, APR-004, UF-H | 1 extension in 2 | UNCLASSIFIED, P0, P0, P0/P1 | 60, 38, 48, 50 | M |
| 64 | announcements | Announcements with targeting | HRO-004, SSP-001 | 2 | P1, P1 | 24, 50, 44 | M |
| 65 | policy-hub | Policy hub and acknowledgements | DOC-005, NT-13, UF-I | 2 | P1, P1, P1 (basic) | 36, 64, 30, 45 | M |
| 66 | employee-home | Employee home | SSP-001, SSP-002 | 2 | P1, P1 | 51, 58, 60, 40, 46, 64, 65, 36 | M |
| 67 | report-library | Report library and workforce reports | RPT-001, RPT-003, RPT-A1, RPT-O1, RPT-O2, UF-K | 2 | P1 x5, P1 (basic) | 35, 37, 36, 46, 47, 29, 44 | S |
| 68 | time-leave-reports | Attendance and leave reports, scheduled delivery | RPT-A2, RPT-A3, RPT-L1, AU-13 | 2 | P1 x4 | 67, 53, 56, 58, 60 | S |
| 69 | manager-team-view | Team view and live attendance board | MGR-002, ATT-012, MGR-003 | 2 | P1, P1, P0 | 53, 52, 54, 60, 61, 46 | S |
| 70 | hr-dashboard | HR dashboard | RPT-A1, RPT-A3, RPT-003, UF-K | 2 | P1 | 67, 68, 69, 36, 46, 47 | S |
| 71 | mobile-pwa-accessibility | Mobile shell, installable app, accessibility | SSP-003, AC-07 | 2 | P1, UNCLASSIFIED | 66, 51, 60 | M |
| 72 | hr-ops-completion | Effective-dated org changes, bulk employment changes | HRO-001, HRO-005, DOC-003 | 2 (DOC-003 is Phase 3) | P1, P1, P1 | 35, 41, 56 | S |
| 73 | biometric-connector (optional) | Biometric punch connector | ATT-011 | 2 | P2 | 53, 15, 29, 41, 44 | S |
| 74 | device-mapping-health (optional) | Device mapping and health | ATT-011, NT-24 | 2 | P2, P1 | 73 | S |
| 75 | sso (optional) | SSO via OIDC or SAML | PLT-010 | 2 | P2 | 31, 32, 27, 44 | S |
| 76 | phase-2-gate | Phase 2 gate, pilot month | §18 criteria, AC-01 to AC-10 | 2 | UNCLASSIFIED | 44 to 75 | L |

Finding: spec 72 covers DOC-003 (letter generation), which the PRD marks P1 but places in Phase 3. The PRD is inconsistent on this; the owner must decide whether letters move to Phase 2 or stay in Phase 3.

---

## Report 3 - PRD priority matrix

### 3a. Feature-level matrix

| Feature No. | Feature Name | PRD IDs | Original Priority | Implementation Priority | Status | Dependencies | Current Action |
|---|---|---|---|---|---|---|---|
| 39 | Approval chain configuration | HRO-003, APR-001, UF-H | P1 (basic form), P0 (APR-001), P0/P1 (UF-H) | Now, Sprint 2 | In progress (schemas) | 38 | Build |
| 40 | Requests inbox and self-service | EMP-004, SSP-002, MGR-001, APR-007 | P1, P1, P1, P1 | Now, Sprint 2 (after 39) | Not started | 39, 34 | Build without UF-O |
| 41 | Bulk import and export | PLT-009, HRO-005, AC-08 | P1, P1, UNCLASSIFIED | Now, Sprint 3 (parallel to 39) | Not started | 34, 35, 29 | Build |
| 42 | Phase 1 gate | §18, §17, §13, §14 | UNCLASSIFIED (mandatory) | After 39 to 41 | Not started | 22 to 41 | Build |
| 44 | Phase 2 kickoff | D-2, D-8, D-9, D-10, D-12, Q-1, Q-2 | decisions | Start after 42; needs owner input | Not started | 42 | Decisions, no code |
| 45 | Notifications v2 | NTF-003, NTF-001 | P1, P0 | Phase 2 wave 1 | Not started | 30, 44 | Build |
| 46 | Onboarding checklist | ONB-001, ONB-002, AU07, TSK-006 | P1 | Phase 2 wave 2 | Not started | 34, 35, 36, 30, 29, 44 | Build (manual tasks deferred) |
| 47 | Resignation | ONB-006, NT-21 | P1 | Phase 2 wave 2 | Not started | 35, 37, 38, 33, 30 | Build |
| 48 | Holiday calendars | LVE-007 | P1 | Phase 2 wave 1 | Not started | 24, 33, 35, 44 | Build |
| 49 | Shifts roster | ATT-003 | P1 | Phase 2 wave 1 | Implemented locally 2026-12-07 (uncommitted, not accepted; see spec-49-progress.md) | 48, 33, 35 | Build |
| 50 | Attendance rules | ATT-002, ATT-006 | P1 | Phase 2 wave 1 | Not started | 49, 33 | Build |
| 51 | Punch web and mobile | ATT-001, ATT-006 | P1 | Phase 2 wave 1 | Not started | 50, 23, 28 | Build |
| 52 | Geofencing | ATT-004 | P1 | Phase 2 wave 2 | Not started | 51, 24, 44 | Build (selfie deferred) |
| 53 | Attendance processing | ATT-007, AU01, NT-07 | P1 | Phase 2 wave 1 | Not started | 50, 51, 48, 29, 30 | Build |
| 54 | Regularization | ATT-008, MGR-001 | P1 | Phase 2 wave 2 | Not started | 53, 37, 38, 36, 52 | Build (monthly-cap notice deferred) |
| 55 | Attendance register | ATT-007 | P1 | Phase 2 wave 2 | Not started | 53, 54, 52 | Build (dispute path deferred) |
| 56 | Attendance lock | ATT-014, NT-09 | P1 | Phase 2 wave 2 | Not started | 55, 54, 50, 33 | Build |
| 57 | Leave types and policy | LVE-001, LVE-002, LVE-003 | P1 | Phase 2 wave 3 | Not started | 48, 50, 33, 44 | Build |
| 58 | Leave ledger | LVE-005 | P1 | Phase 2 wave 3 | Not started | 57, 41, 28 | Build (resolves Conflict 1) |
| 59 | Accrual and year-end | LVE-002, LVE-003, AU02, AU03 | P1 | Phase 2 wave 3 | Not started | 58, 46, 35, 29, 30 | Build (NT-11 deferred) |
| 60 | Leave apply and approval | LVE-004, NT-01, NT-04 | P1, P0, P0 | Phase 2 wave 3 | Not started | 58, 57, 49, 48, 53, 56, 37, 38, 36 | Build |
| 61 | Team leave calendar | LVE-006, MGR-001 | P1 | Phase 2 wave 3 | Not started | 60, 40, 48 | Build |
| 62 | Loss of pay inputs | LVE-009 | P1 | Phase 2 wave 3 | Not started | 56, 60, 53 | Build |
| 63 | Absence-aware routing | APR-003, APR-004, UF-H | P0, P0, P0/P1 | Phase 2 wave 3 | Not started | 60, 38, 48, 50 | Build |
| 64 | Announcements | HRO-004, SSP-001 | P1 | Phase 2 wave 2 | Not started | 24, 50, 44 | Build |
| 65 | Policy hub | DOC-005, NT-13, UF-I | P1 | Phase 2 wave 2 | Not started | 36, 64, 30, 45 | Build (AI search is P3, deferred) |
| 66 | Employee home | SSP-001, SSP-002 | P1 | Phase 2 wave 2 | Not started | 51, 58, 60, 40, 46, 64, 65, 36 | Build |
| 67 | Report library | RPT-001, RPT-003, RPT-A1, RPT-O1, RPT-O2, UF-K | P1 | Phase 2 wave 2 | Not started | 35, 37, 36, 46, 47, 29, 44 | Build (custom builder deferred) |
| 68 | Attendance and leave reports | RPT-A2, RPT-A3, RPT-L1, AU-13 | P1 | Phase 2 wave 3 | Not started | 67, 53, 56, 58, 60 | Build |
| 69 | Manager team view | MGR-002, ATT-012 | P1 (MGR-003 P0, done) | Phase 2 wave 2 | Not started | 53, 52, 54, 60, 61, 46 | Build |
| 70 | HR dashboard | §10 HR screen, RPT-A1, RPT-A3, UF-K | P1 | Phase 2 wave 3 | Not started | 67, 68, 69, 36, 46, 47 | Build |
| 71 | Mobile PWA and accessibility | SSP-003, AC-07 | P1 | Phase 2 wave 3 | Not started | 66, 51, 60 | Build |
| 72 | HR ops completion | HRO-001, HRO-005 | P1 | Phase 2 wave 3 | Partial (HRO-001 exists in part) | 35, 41, 56 | Build (letters DOC-003 deferred; see Report 5) |
| 73 | Biometric connector | ATT-011 | P2 | Deferred (PRD-1) | Not started | 53, 15, 29, 41, 44 | Keep in backlog |
| 74 | Device mapping and health | ATT-011, NT-24 | P2, P1 | Deferred with 73 | Not started | 73 | Keep in backlog |
| 75 | SSO | PLT-010 | P2 | Deferred | Not started | 31, 32, 27, 44 | Keep in backlog |
| 76 | Phase 2 gate | §18 criteria | UNCLASSIFIED | Last in Phase 2 | Not started | 44 to 75 | Build after pilot month |

### 3b. Function-level matrix (Phase 1 remaining and Phase 2)

Decision values: YES (implement in current cycle), NO (defer, keep in backlog), DEPENDENCY ONLY (lower priority, needed to finish a P0 or P1 item). UNCLASSIFIED rows are cross-cutting criteria and follow their parent spec.

| Feature | Functionality | PRD ID | PRD Priority | Current Status | Implement Now? | Reason |
|---|---|---|---|---|---|---|
| 39 | Basic chain form (step, who, SLA) | HRO-003 | P1 | Schemas only | YES | P1 |
| 39 | Chain for each request type, conditions and steps | APR-001 | P0 | Engine exists; no config | YES | P0 |
| 39 | Preview of resolved path, no side effects | UF-H | P0/P1 | Missing | YES | Safeguard in P1 scope |
| 39 | No-eligible-approver alert on publish | UF-H, APR-004 | P0 | Engine HR fallback exists | YES | P0 |
| 39 | Visual workflow studio | HRO-003, APR-008 | P3 | Missing | NO | P3 |
| 40 | Requests screen (waiting on me, my requests) | SSP-002, MGR-001 | P1 | Inbox API only | YES | P1 |
| 40 | Self-service profile edit, sensitive via approval | EMP-004 | P1 | Missing | YES | P1 |
| 40 | Approve, reject with comment, send back in UI | APR-005 | P0 | API only | YES | P0 |
| 40 | Bulk approve mechanism for low-risk types | APR-007 | P1 | Missing | YES | P1 (no P1 type yet; mechanism only) |
| 40 | Data-correction "Report an error" | UF-O | P2 | Missing | NO | P2; keep text in spec 40 marked deferred |
| 40 | Notify requester on decision (reason on reject) | NT-04 | P0 | Engine exists | YES | P0 |
| 41 | Employee CSV import with validation preview | PLT-009 | P1 | Missing | YES | P1 |
| 41 | Employee export honouring field permissions | PLT-009 | P1 | Audit export only | YES | P1 |
| 41 | Import preview with per-row reasons, all-or-nothing | AC-08 | UNCLASSIFIED | Missing | YES | Cross-cutting, required by gate |
| 41 | Employment-history import | PLT-009, EMP-002 | P1 | Missing | YES | P1 (gate criterion) |
| 41 | Partial import option | AC-08 | UNCLASSIFIED | Missing | YES | Part of spec 41 |
| 41 | Cancel before confirm (undo after commit deferred) | HRO-005 | P1 | Missing | YES (cancel only) | P1; undo deferred per spec note |
| 42 | Authorization matrix from PRD section 7 | PRD §17 | UNCLASSIFIED | Set-only test | YES | Gate criterion |
| 42 | Audit completeness test | §13 | P0 | Missing | YES | Gate criterion |
| 42 | Performance baseline | §14 | UNCLASSIFIED | Missing | YES | Gate criterion |
| 42 | Threat model and security review | §13 | P1 | Missing | YES | P1 |
| 42 | Dependency and secret scanning in CI | §13 | P1 | Partial (CI file exists) | YES | P1 |
| 42 | External penetration test | §13 | P1 | Missing | NO | Needed before first customer go-live, not before gate; keep in backlog |
| 42 | Document reconciliation | guardrail 19 | UNCLASSIFIED | Missing | YES | Gate criterion |
| 44 | Pilot policy intake | D-2, Q-1, Q-2 | decisions | Missing | NO (owner input needed) | Requires pilot customer |
| 45 | Digest mode | NTF-003 | P1 | Missing | YES | P1 |
| 45 | Template editor | NTF-001 | P0 | Partial | YES | P0 |
| 45 | Quiet hours | §6.3 rule | UNCLASSIFIED | Missing | YES | Part of NTF-003 scope |
| 46 | Joining form and checklist | ONB-001 | P1 | Missing | YES | P1 |
| 46 | Onboarding templates | ONB-002 | P1 | Missing | YES | P1 |
| 46 | Module-generated tasks | TSK-006, AU07 | P1 | Missing | YES | P1 |
| 46 | Reminders for onboarding tasks | NT-19 | P2 | Missing | DEPENDENCY ONLY | Needed by ONB-002 reminders |
| 46 | Manual tasks | TSK-001 | P2 | Missing | NO | P2 |
| 47 | Resignation submission and notice calculation | ONB-006 | P1 | Missing | YES | P1 |
| 47 | Resignation notification | NT-21 | P1 | Missing | YES | P1 |
| 47 | Clearance checklist | ONB-007 | P2 | Missing | NO | P2 |
| 48 | Holiday calendars per branch | LVE-007 | P1 | Missing | YES | P1 |
| 49 | Shift master and roster | ATT-003 | P1 | Partial (one default shift) | YES | P1 |
| 50 | Attendance policy rules | ATT-002 | P1 | Missing | YES | P1 |
| 50 | Breaks and net working hours rules | ATT-006 | P1 | Missing | YES | P1 |
| 51 | Web and mobile punch | ATT-001 | P1 | Missing | YES | P1 |
| 51 | Break punches | ATT-006 | P1 | Missing | YES | P1 |
| 52 | Geofence radius per branch | ATT-004 | P1 | Missing | YES | P1 |
| 52 | Selfie capture | ATT-005 | P2 | Missing | NO | P2 |
| 52 | Location at punch only | §6.6 rule | UNCLASSIFIED | Missing | YES | Parent spec 52 |
| 53 | Day processing and status | ATT-007 | P1 | Missing | YES | P1 |
| 53 | Missing-punch notice | NT-07 | P1 | Missing | YES | P1 |
| 54 | Regularization request and approval | ATT-008 | P1 | Missing | YES | P1 |
| 54 | Monthly-cap notice | NT-08 | P2 | Missing | NO | P2 |
| 54 | Manager decision context | MGR-001 | P1 | Missing | YES | P1 |
| 55 | Attendance register and exceptions | ATT-007 | P1 | Missing | YES | P1 |
| 55 | Attendance dispute path | UF-O | P2 | Missing | NO | P2 |
| 56 | Lock per payroll period | ATT-014 | P1 | Table only | YES | P1 |
| 56 | Lock reminders | NT-09 | P1 | Missing | YES | P1 |
| 57 | Leave types | LVE-001 | P1 | Missing | YES | P1 |
| 57 | Accrual and carry-forward rules | LVE-002, LVE-003 | P1 | Missing | YES | P1 |
| 58 | Ledger-derived balance (Conflict 1) | LVE-005 | P1 | Conflict | YES after decision DEC-1 | Blocked on Proposal 1 |
| 59 | Accrual execution and year-end job | LVE-002, LVE-003, AU02, AU03 | P1 | Missing | YES | P1 |
| 59 | Low-balance and expiry notices | NT-11 | P2 | Missing | NO | P2 |
| 60 | Leave request and approval | LVE-004 | P1 | Missing | YES | P1 |
| 60 | Notices for request and decision | NT-01, NT-04 | P0 | Engine exists | YES | P0 |
| 61 | Team calendar and conflict warning | LVE-006 | P1 | Missing | YES | P1 |
| 62 | Loss-of-pay inputs | LVE-009 | P1 | Missing | YES | P1 |
| 63 | Absence-aware routing | APR-003, APR-004 | P0 | Delegation exists | YES | P0 |
| 63 | Working-time SLA | UF-H | P0/P1 | Missing | YES | P1 |
| 64 | Announcements with targeting | HRO-004 | P1 | Missing | YES | P1 |
| 65 | Policy hub and acknowledgements | DOC-005 | P1 | Missing | YES | P1 |
| 65 | Policy notice | NT-13 | P1 | Missing | YES | P1 |
| 65 | Keyword search | UF-I | P1 (basic) | Missing | YES | P1 basic |
| 65 | AI search | UF-I | P3 | Missing | NO | P3 |
| 66 | Employee home | SSP-001 | P1 | Placeholder | YES | P1 |
| 66 | Request status on home | SSP-002 | P1 | Missing | YES | P1 |
| 67 | Report library with definition and refresh | RPT-001, RPT-003 | P1 | Missing | YES | P1 |
| 67 | Headcount report | RPT-A1 | P1 | Missing | YES | P1 |
| 67 | Pending approvals report | RPT-O1 | P1 | Missing | YES | P1 |
| 67 | Documents and probation due report | RPT-O2 | P1 | Missing | YES (documents part; probation when built) | P1 |
| 67 | Custom report builder | RPT-002 | P2 | Missing | NO | P2 |
| 68 | Attendance summary, absenteeism, leave utilisation | RPT-A2, RPT-A3, RPT-L1 | P1 | Missing | YES | P1 |
| 68 | Scheduled reports via secure links | AU-13 | P1 | Missing | YES | P1 |
| 68 | Late arrivals report | RPT-A4 | P2 | Missing | NO | P2 |
| 69 | Team view | MGR-002 | P1 | Missing | YES | P1 |
| 69 | Live attendance board | ATT-012 | P1 | Missing | YES | P1 |
| 70 | HR dashboard widgets | §10 screen inventory | P1 | Placeholder | YES | P1 |
| 70 | Compliance list | UF-K | P1 | Partial | YES | P1 basic |
| 71 | 360 px layouts | SSP-003 | P1 | Unverified | YES | P1 |
| 71 | Accessibility pass | AC-07 | UNCLASSIFIED | Unverified | YES | Cross-cutting |
| 72 | Effective-dated org changes | HRO-001 | P1 | Partial | YES | P1 |
| 72 | Bulk status change | HRO-005 | P1 | Missing | YES | P1 |
| 72 | Letter generation | DOC-003 | P1 (PRD places in Phase 3) | Missing | NO (Phase 3) | Roadmap conflict; see Report 5 |
| 73 | Biometric connector | ATT-011 | P2 | Missing | NO | P2, paused by PRD-1 |
| 74 | Device mapping | ATT-011 | P2 | Missing | NO | P2 |
| 74 | Integration failure notice | NT-24 | P1 | Partial (email job) | YES | Already covered by spec 41 |
| 75 | SSO | PLT-010 | P2 | Missing | NO | P2 |
| 75 | MFA interaction | PLT-002 | P0 | Complete | YES (regression only) | P0, verify not broken |
| 76 | Gate criteria | §18 | UNCLASSIFIED | Missing | YES | Gate |

---

## Report 4 - High-priority implementation list (before first release)

Scope of the first release is set in release-scope-v1.md. The P0 and P1 functions below are the minimum for that release.

Phase 1 (must finish):
1. Spec 39: APR-001, HRO-003 basic form, UF-H preview and alert.
2. Spec 40: EMP-004, SSP-002, MGR-001, APR-005 UI, APR-007 mechanism, NT-04 on decision.
3. Spec 41: PLT-009 import and export, AC-08, HRO-005 cancel before confirm, NT-24 on failure.
4. Spec 42: gate items in Report 1.

Phase 2 pilot-critical P0 and P1 (the first attendance and leave release, only if the pilot needs them):
- Attendance: ATT-001, ATT-002, ATT-003, ATT-006, ATT-007, ATT-008, ATT-014 (specs 49 to 56).
- Leave: LVE-001 to LVE-005, LVE-007, LVE-009 (specs 48, 57, 58, 62), plus LVE-004 and LVE-006 (specs 60, 61).
- Self-service and manager: SSP-001, SSP-002, MGR-002, ATT-012 (specs 66, 69).
- Reports: RPT-001, RPT-003, RPT-A1, RPT-A2, RPT-A3, RPT-L1, RPT-O1, RPT-O2, AU-13 (specs 67, 68).
- Notifications: NTF-001, NTF-003, NT-01, NT-04, NT-07, NT-09, NT-13, NT-21 (specs 45, 53, 56, 60, 65, 47).
- Onboarding and resignation: ONB-001, ONB-002, ONB-006, AU07, TSK-006 (specs 46, 47).

Mandatory dependency exceptions (lower priority but needed):
- NT-19 (P2) for ONB-002 reminders (spec 46).
- NT-24 (P1) is already in scope through spec 41.

PRD gate that stays in force: Phase 2 pilot must run a full month without spreadsheets, and the attendance lock must work (spec 76). This is an internal pilot, not external release.

---

## Report 5 - Deferred feature backlog (keep all; do not delete)

Each item keeps its PRD ID, description, priority, reason and dependencies.

| Item | PRD ID | Original priority | Reason deferred | Dependencies | Backlog status |
|---|---|---|---|---|---|
| Biometric device integration | ATT-011 | P2 | PRD-1 pause; P2 | 53, 15, 29, 41, 44 | DEFERRED |
| Device mapping and health | ATT-011, NT-24 (part) | P2 | P2; follows 73 | 73 | DEFERRED |
| SSO | PLT-010 | P2 | P2 | 31, 32, 27, 44 | DEFERRED |
| Selfie capture | ATT-005 | P2 | P2; legal review (D-12) | 52, 44 | DEFERRED |
| Overtime | ATT-009 | P2 | P2 | 50, 53, 37 | NOT STARTED |
| Remote and field attendance | ATT-010 | P2 | P2 | 52 | NOT STARTED |
| Attendance anomaly warnings | ATT-013 | P3 | P3 | 53 | NOT STARTED |
| Monthly regularization cap notice | NT-08 | P2 | P2 | 54 | DEFERRED |
| Attendance dispute path | UF-O | P2 | P2 | 55 | DEFERRED |
| Leave balance low or expiry notices | NT-11 | P2 | P2 | 59 | DEFERRED |
| Sandwich leave | LVE-008 | P2 | P2; legal review | 57 | NOT STARTED |
| Policy simulation for leave | LVE-010 | P2 | P2 | 57, 58 | NOT STARTED |
| Compensatory off | LVE-011 | P2 | P2 | 59, 53 | NOT STARTED |
| Manual tasks and subtasks | TSK-001 to TSK-005 | P2 | P2 | 46 | NOT STARTED |
| Clearance checklist | ONB-007 | P2 | P2 | 47 | NOT STARTED |
| Exit interview | ONB-008 | P2 | P2 | 47 | NOT STARTED |
| Probation tracking | ONB-005 | P2 | P2 | 46 | NOT STARTED |
| Policy acknowledgement for onboarding | ONB-004 | P2 | P2 | 65 | NOT STARTED |
| Onboarding task reminders | NT-19 | P2 | Needed by ONB-002 (dependency only) | 46 | DEPENDENCY ONLY |
| Custom report builder | RPT-002 | P2 | P2 | 67 | NOT STARTED |
| Late arrivals report | RPT-A4 | P2 | P2 | 53 | NOT STARTED |
| AI policy search | UF-I (search part) | P3 | P3 | 65 | NOT STARTED |
| Letter generation (Phase 3 by roadmap) | DOC-003 | P1 (roadmap Phase 3) | Roadmap places it in Phase 3 | 36, 72 | DEFERRED, owner to confirm |
| Undo window for bulk operations | HRO-005 (part) | P1 | Spec 41 note: deferred | 41 | DEFERRED |
| Visual workflow studio | APR-008, HRO-003 (visual) | P3 | P3 | 39 | NOT STARTED |
| Bulk approval beyond mechanism | APR-007 (types) | P1 | No P1 type yet | 40 | DEFERRED until a low-risk type exists |
| Permission delegation (non-approval) | RULE-4 (permission part) | P1 | Schema accepts, no effect | 38 | DEFERRED |
| Phase 3 onward: payroll, statutory, expenses, recruitment, performance, assets, learning, engagement, assistant, public API, webhooks, PWA-native | multiple | P1 to P3 | Later phases; specs not yet written | various | NOT STARTED |

Items with no owning spec (found by checking every P0 and P1 ID against the feature specs; the check matched on ID text, so formatting-only differences were excluded):
- AU-12 general retention job: spec 52 covers only the punch-coordinate part. The general job is not scheduled in any spec. Owner needed: assign to spec 42 or a new spec.
- RULE-7 quarterly access-review report: not owned by any spec.
- AU-16 weekly backup verification: spec 42 lists it as an operations item; no spec builds it. Required by PRD §17 and marked P0.
- PLT-008 HR notification on account recovery: not in spec 31 scope as far as the spec text shows; to verify.
- EMP-006 phone and identity-number duplicate check at create: spec 34 covers statutory identifiers; create-time phone check not stated.
- Phase 3 and later items (EXP, PAY, STA, NT-14 to NT-17, RPT-P, UF-M, AU-10, AU-11, payroll screens): no specs yet, expected by the phase README.

---

## Report 6 - Dependency-based roadmap and sprint plan

Phase 1 completion (Sprints 2 and 3), then Phase 2 wave 1 once the gate is green.

| Sprint | Dates | Goal | Items (spec, PRD IDs) | Dependencies | Acceptance |
|---|---|---|---|---|---|
| S2 | Nov 30 to Dec 6 | Approval chains usable end to end; self-service through approval | 39 (APR-001, HRO-003, UF-H); 40 starts (EMP-004, SSP-002, MGR-001) | 38 done; DEC-3 for release, not build | Chain previews a path; a profile change reaches the approver's inbox; decision writes audit and notice |
| S2 (parallel) | Nov 30 to Dec 6 | Import and export | 41 (PLT-009, AC-08, HRO-005 cancel) | 34, 35, 29 done | 200-row file imports with history; 3 bad rows listed and nothing committed in all-or-nothing mode |
| S3 | Dec 7 to Dec 13 | Finish 40; gate 42 work; Phase 2 kickoff only if owner input is ready | 40 finish (APR-005 UI, APR-007 mechanism, NT-04); 42 gate items; 44 (decisions) | 39 and 41 done | Gate items each have a passing test or a recorded document; 44 decisions logged |
| S4 | Dec 14 to Dec 20 | Stabilise; gate closed; Phase 2 wave 1 starts only after the gate | 42 close; then 45 (NTF-003, NTF-001) and 48, 49, 50 (LVE-007, ATT-003, ATT-002, ATT-006) if gate is green | 42 green | Gate green; Phase 2 wave 1 specs in test |
| Release verification | Dec 21 to Dec 23 | Go or no-go | Release-scope-v1.md gates | All above | Owner decision |

Phase 2 waves after the first release (Sprint 5 onward, two-week sprints):
- Wave 1: 45, 48, 49, 50, 51, 53 (attendance foundation and day processing).
- Wave 2: 52, 54, 55, 56, 64, 65, 66, 69 (regularization, lock, announcements, policy hub, employee home, team view).
- Wave 3: 57, 58, 59, 60, 61, 62, 63, 67, 68, 70, 71, 72 (leave, reports, dashboards, PWA, HR ops). Spec 58 waits on decision DEC-1.
- Optional and pilot-dependent: 46 and 47 can run in parallel with wave 1 if capacity allows (onboarding and resignation are P1 but not on the attendance critical path). 73, 74, 75 only if the owner re-prioritises.
- Gate: 76 after the pilot month.

Dependency rules applied:
- No Phase 2 spec starts before spec 42 is green (phase README).
- 58 (leave ledger) needs DEC-1 before it is built.
- 60 (leave apply) needs 56 (lock) because of PRD rule on locked periods.
- 40 needs 39.
- 41 can run in parallel with 39.

Capacity note: at about 25 story points per sprint (assumption from sprint-plan-30-day.md), Phase 2 waves 1 to 3 are roughly 12 to 14 spec-sized units and will take more than one release cycle. This is a planning estimate, not a commitment.

---

## Report 7 - First implementation task

Highest-priority unfinished Phase 1 item: spec 39 (APR-001, HRO-003 basic, UF-H safeguards).

Steps taken and remaining:
1. Done: read spec 39 in full; confirmed the shared schemas exist (uncommitted, preserved); copied spec goals into context/current-feature.md (workflow step 1).
2. Not started (needs your go-ahead for branch and commit): create feature/39-approval-chain-config. The repo's rule is to ask before commit; the uncommitted schemas are on harsh and will carry over to the branch.
3. Next in order: (a) draft and publish service on lib/approvals/chains.ts, reusing publishApprovalChain; (b) preview evaluator that returns the resolved path without writing, sending or auditing; (c) routes under /api/approvals/chains with describeRoute entries (spec 43 coverage test enforces these); (d) the /settings/approvals screen; (e) tests 1 to 9 from the spec.

Blockers for the first task: none for the build. DEC-3 (approval fallback) blocks release of spec 39, not its build, because preview reports fallback paths and the fallback rule is the thing being previewed.

---

## Open items from this review

- Confirm the sprint dates and capacity assumption.
- Decide DEC-1 (leave ledger) before spec 58.
- Decide DEC-3 (approval fallback) before any release that includes spec 39 or 40.
- Decide DOC-003 phase placement (PRD conflict: P1 but Phase 3).
- Assign owners for the unowned items listed in Report 5.
- Confirm whether PLT-008 HR notification and EMP-006 create-time phone check are in scope of specs 31 and 34.

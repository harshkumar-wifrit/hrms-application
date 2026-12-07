# Feature Specs — PRD Phase 2: Attendance, Leave, Self-Service

Build order for **PRD Phase 2** (`../../prd/hrms-prd.md` §18): "Attendance with shifts, geofencing and regularization; leave policies and ledger; holiday calendars; employee portal and manager inbox; basic reports; optional biometric import." Gate: "**the pilot customer runs a full month without spreadsheets and the attendance lock works**."

Numbering continues from Phase 1 (one global sequence, so branches stay `feature/NN-name`). One spec = one branch = one commit, as in Phase 1.

## Before you start

- **Phase 1 gate first.** Building 45+ starts only when spec 42 is green (PRD: "each phase ends at a gate that must pass before the next phase starts").
- **Spec 44 first.** These specs were written on 3 Nov 2026, before the pilot's policy documents existed. Spec 44 maps the pilot's real rules onto them and edits any spec the intake changes **before** that spec is started (PRD §18 dependency "real policy documents from the pilot customer"; R-03).
- Every spec lists the PRD IDs it implements and copies the PRD's Given/When/Then criteria into its tests. Keep `../../prd-traceability.md` in step, in the same commit.
- **Phase 2 analysis (2026-12-02):** before starting a spec, check its gaps in [`../../phase-2-gaps-and-decisions.md`](../../phase-2-gaps-and-decisions.md) and its settings in [`../../phase-2-settings-inventory.md`](../../phase-2-settings-inventory.md). Client inputs are listed in [`../../phase-2-client-policy-requirements.md`](../../phase-2-client-policy-requirements.md) and asked in [`../../phase-2-client-questionnaire.md`](../../phase-2-client-questionnaire.md). Feature summary: [`../../phase-2-requirements.md`](../../phase-2-requirements.md). Test data: [`../../phase-2-test-data-requirements.md`](../../phase-2-test-data-requirements.md).

## Workflow per spec

Same as Phase 1 (`../README.md`): copy the spec into `context/current-feature.md` → branch `feature/NN-name` → implement → `npm run test`, `npm run test:integration`, `npm run lint`, `npm run build` (+ `npm run test:e2e` from spec 71) and a browser walkthrough → commit (ask first) → merge → mark complete.

## Standing rules for every Phase 2 spec

- **Every new tenant table** gets `tenantId`, the RLS policy and grants of the new-model checklist (spec 23), and is reached through `tenantPrisma` / `tenantTransaction` only.
- **Every new route** has its `describeRoute()` entry (spec 43) and a `withTenant(handler, { module, permission })` guard; another tenant's ids answer **404**.
- **Every sensitive change** writes `writeAudit` in the same transaction; background work goes through `enqueue` + `registerJob` (spec 29); notices through `notify` with a catalogue entry and a **priority** (spec 45).
- **Configuration is policy**: rules are registered policy types (spec 33), effective-dated and never edited once published; nothing from the pilot is hardcoded.
- **Approvals go through the engine** (`registerApprovalOutcome`, with the new optional `approvePermission` from spec 54); nothing approves outside it.
- **Modules talk through services**, not each other's tables (§14; enforced by a lint rule in 76): attendance, leave, holidays and approvals call exported functions such as `scheduleFor`, `holidayFor`, `balanceOf`, `isAway`.
- **New permissions** are added to `apps/api/src/lib/access/role-templates.ts` (the only place a default grant is written) and back-filled into existing tenants' system roles by the spec's migration, only where missing (the `policy_versions` migration pattern).
- **Locked periods** are checked with `isDateLocked` on every write that touches a date.
- `PunchLog`, `AuditLog`, the leave ledger and the lock snapshots are **append-only** in the database.

## Order

| # | Spec | Implements (PRD) | Depends on |
|---|---|---|---|
| 44 | `44-phase-2-kickoff.md` | §18 Phase 2 dependencies, D-2, D-8, D-9, D-10, D-12, Q-1, Q-2, R-03 | 42 |
| 45 | `45-notifications-v2.md` | NTF-003, NTF-001 (template editor), §6.3 quiet hours | 30, 44 |
| 46 | `46-onboarding-checklist.md` | ONB-001, ONB-002, AU-07, TSK-006, NT-19, W-4 steps 5–6 | 34, 35, 36, 30, 29, 44 |
| 47 | `47-resignation.md` | ONB-006, NT-21, W-5 steps 1–2 | 35, 37, 38, 33, 30 |
| 48 | `48-holiday-calendars.md` | LVE-007, §13 per-branch holiday lists | 24, 33, 35, 44 |
| 49 | `49-shifts-roster.md` | ATT-003, §6.6 midnight shifts, §17 area 5 (time zones) | 48, 33, 35 |
| 50 | `50-attendance-rules.md` | ATT-002, ATT-006 (rules), AC-03, day evaluator | 49, 33 |
| 51 | `51-punch-web-mobile.md` | ATT-001, ATT-006 (breaks), §14 punch burst | 50, 23, 28 |
| 52 | `52-geofencing.md` | ATT-004, D-12, §11 punch coordinates, AU-12 (coordinates) | 51, 24, 44 |
| 53 | `53-attendance-processing.md` | ATT-007, AU-01, NT-07, W-2 step 1 | 50, 51, 48, 29, 30 |
| 54 | `54-regularization.md` | ATT-008, W-2, NT-08, MGR-001 context | 53, 37, 38, 36, 52 |
| 55 | `55-attendance-register.md` | ATT-007 (exceptions), §6.6 permissions, UF-O | 53, 54, 52 |
| 56 | `56-attendance-lock.md` | ATT-014, NT-09, AC-10, §18 gate criterion | 55, 54, 50, 33 |
| 57 | `57-leave-types-policy.md` | LVE-001, LVE-002/003 (rules) | 48, 50, 33, 44 |
| 58 | `58-leave-ledger.md` | LVE-005, §11 ledger, §17 area 2 | 57, 41, 28 |
| 59 | `59-leave-accrual-year-end.md` | LVE-002/003 (jobs), AU-02, AU-03, NT-11 | 58, 46, 35, 29, 30 |
| 60 | `60-leave-apply-approval.md` | LVE-004, W-1, NT-01, NT-04 | 58, 57, 49, 48, 53, 56, 37, 38, 36 |
| 61 | `61-team-leave-calendar.md` | LVE-006, MGR-001 (calendar strip) | 60, 40, 48 |
| 62 | `62-lop-period-inputs.md` | LVE-009, AC-10 (snapshot) | 56, 60, 53 |
| 63 | `63-approvals-absence-routing.md` | AC-04, APR-003/004 extensions, UF-H | 60, 38, 48, 50 |
| 64 | `64-announcements.md` | HRO-004 | 24, 50, 44 |
| 65 | `65-policy-hub.md` | DOC-005, NT-13, UF-I (basic) | 36, 64, 30, 45 |
| 66 | `66-employee-home.md` | SSP-001, SSP-002 | 51, 58, 60, 40, 46, 64, 65, 36 |
| 67 | `67-report-library.md` | RPT-001, RPT-003, RPT-A1, RPT-O1, RPT-O2 (basic), D-10 | 35, 37, 36, 46, 47, 29, 44 |
| 68 | `68-time-leave-reports.md` | RPT-A2, RPT-A3, RPT-L1, AU-13 | 67, 53, 56, 58, 60 |
| 69 | `69-manager-team-view.md` | MGR-002, ATT-012, W-2 step 5 | 53, 52, 54, 60, 61, 46 |
| 70 | `70-hr-dashboard.md` | §10 HR dashboard | 67, 68, 69, 36, 46, 47 |
| 71 | `71-mobile-pwa-accessibility.md` | SSP-003, AC-07, PWA, WCAG 2.2 AA, e2e suite | 66, 51, 60 |
| 72 | `72-hr-ops-completion.md` | HRO-001 (complete), HRO-005 (bulk changes) | 35, 41, 56 |
| 73 | `73-biometric-connector.md` *(optional)* | ATT-011, §12 devices, R-07 | 53, 15, 29, 41, 44 |
| 74 | `74-device-mapping-health.md` *(optional)* | ATT-011, NT-24, AC-06 | 73 |
| 75 | `75-sso.md` *(optional)* | PLT-010, §12 identity provider | 31, 32, 27, 44 |
| 76 | `76-phase-2-gate.md` | §18 Phase 2 completion, §17 release gates | 44 – 75 |
| 78 | `78-individual-user-permissions.md` *(P0 approved 2026-12-06; implemented and locally verified 2026-12-07, uncommitted; PRD-author sign-off and Neon run pending)* | RBAC-OVR-1 (PRD amendment to §7 rule 8), PLT-004 extension | 25, 26, 26a, 27, 28, 30, 32, 37, 38, 43, fix 09 |

**Spec 78 (added 2026-12-06)** is P0 and is to be built **before the remaining Phase 2 specs (49 onward) continue**. Approved by the owner 2026-12-06 (D-78-1 to D-78-6). Number 77 is intentionally unassigned (decision 09-7 moved Fix 09 off it).

**Parallel tracks.** After 44: 45, 46 and 47 can run beside 48–50. 64–65 need only 50 and 36. 72 can start once 56 is merged. 73–75 are built only if spec 44 records the pilot needs them, and can run any time after their dependencies. The leave track (57–62) needs the attendance core (48–56) because days, holidays and locks come from it.

## PRD coverage

| Area | IDs → spec |
|---|---|
| Attendance (D) | ATT-001 → 51 · ATT-002 → 50 (+49 shift overrides) · ATT-003 → 49 · ATT-004 → 52 · ATT-006 → 50, 51, 53 · ATT-007 → 53, 55 · ATT-008 → 54 · ATT-011 → 73, 74 (optional) · ATT-012 → 69 · ATT-014 → 56 |
| Leave (E) | LVE-001 → 57 · LVE-002 → 57, 59 · LVE-003 → 57, 59 · LVE-004 → 60 · LVE-005 → 58 · LVE-006 → 61 · LVE-007 → 48 · LVE-009 → 62 |
| Self-service (I) | SSP-001 → 66 · SSP-002 → 40, 66 · SSP-003 → 71 |
| Manager portal (J) | MGR-001 → 40, 54, 61 · MGR-002 → 69 · MGR-003 → every spec's scoping, 69 |
| HR operations (K) | HRO-001 → 72 · HRO-004 → 64 · HRO-005 → 72 (+41) |
| Reports (P) | RPT-001 → 67, 68 · RPT-003 → 67 · RPT-A1, RPT-O1, RPT-O2 → 67 · RPT-A2, RPT-A3, RPT-L1 → 68 |
| Onboarding & exit (C, moved by §18) | ONB-001, ONB-002 → 46 · ONB-006 → 47 |
| Tasks (H) | TSK-006 → 46 |
| Documents (T) | DOC-005 → 65 |
| Notifications (S) | NTF-001 (editor), NTF-003 → 45 |
| Platform (Q) | PLT-010 → 75 (optional) |
| Notices (§16) | NT-07 → 53 · NT-08 → 54 · NT-09 → 56 · NT-11 → 59 · NT-13 → 65 · NT-19 → 46 · NT-21 → 47 · NT-24 → 74, 75 |
| Automations (§16) | AU-01 → 53 · AU-02, AU-03 → 59 · AU-07 → 46 · AU-12 → 52 (punch coordinates only) · AU-13 → 68 |
| Acceptance (§17) | AC-04 → 63 · AC-06 → 74, 76 · AC-07 → 71 · AC-10 → 56, 62 · AC-01, 02, 03, 08 re-verified → 76 |
| Ideas (§9) | UF-H → 63 · UF-I (basic) → 65 · UF-K (partial) → 67, 70 · UF-O (attendance) → 54, 55 |
| Decisions (§20) | D-2, D-8, D-9, D-10, D-12, Q-1, Q-2 → 44 |

## Permissions added in Phase 2

| Key | Means | Template grants | Spec |
|---|---|---|---|
| `onboarding:configure` | edit onboarding templates | super_admin, hr_admin (all) | 46 |
| `onboarding:manage` | verify joiners, confirm or cancel joining | hr_admin, organization_admin (all); hr_executive (department) | 46 |
| `resignation:submit` | resign | `SELF_SERVICE` | 47 |
| `resignation:manage` | see and manage exits | hr_admin, organization_admin (all); hr_executive (department) | 47 |
| `holiday:manage` | holiday calendars | super_admin, hr_admin (all) | 48 |
| `shift:manage` | shift master | super_admin, hr_admin (all) | 49 |
| `roster:assign` | assign shifts | hr_admin, organization_admin (all); hr_executive (department) | 49 |
| `attendance:approve` | approve regularizations, review punch flags | hr_admin (all); department_head (department); manager (team) | 52 |
| `attendance:read-location` | see punch coordinates | hr_admin (all); hr_executive (department) | 52 |
| `attendance:regularize` | request regularization | `SELF_SERVICE` | 54 |
| `attendance:read` (self) | see own days | added to `SELF_SERVICE` | 55 |
| `attendance:lock` | lock, override, reopen | hr_admin (all) | 56 |
| `attendance:read-locked` | locked periods only | payroll_admin (all) — replaces its `attendance:read` | 56 |
| `leave:read` | see leave and balances | super_admin, organization_admin, hr_admin, auditor (all); hr_executive, department_head (department); manager, team_lead (team); `SELF_SERVICE` | 58 |
| `leave:adjust` | adjust balances, act on behalf | hr_admin, organization_admin (all); hr_executive (department) | 58 |
| `announcement:manage` | announcements | super_admin, organization_admin, hr_admin (all); hr_executive (department) | 64 |
| `policy_hub:manage` | policy documents and acknowledgement reports | super_admin, hr_admin (all) | 65 |
| `report:schedule` | schedule reports to others | super_admin, organization_admin, hr_admin (all) | 68 |

Existing keys put to use: `attendance:check-in` (51), `attendance:correct` (55), `leave:apply` (60), `leave:approve` (60, as the leave source's approve permission), `leave:policy` (57, publishes `leave_rules`), `device:map-users` (73–74), `report:view` / `report:export` (67–68).

## Paused Phase 1 specs this supersedes (decision PRD-1)

16 `iclock-receiver` → 73 · 17 `device-user-mapping` → 74 · 18 `attendance-processing` → 53 · 19 `attendance-register` → 55 · 20 `dashboard` → 69 + 70. Mark them superseded in `../README.md` when 76 reconciles the docs.

## Needs sign-off ("confirm with Aditya")

- 45: which notification types are `urgent`, `normal`, `low`
- 47: whether HR may retract an accepted resignation
- 48: leave stays under the `attendance` module code, or gets its own (Q-3 packaging)
- 59: no claw-back of a front-loaded yearly grant on exit before Phase 3
- 61: employees see colleagues' leave only as "away"
- 64: announcements are in-app only (no §16 notification row)
- 68: a `report.scheduled` notification type citing AU-13
- 75: trusting the identity provider's MFA claim; group claims grant no roles
- Logged as decisions in their specs: branch time zones for attendance (49), the optional `publishPermission` on policy types (57), the optional `approvePermission` on approval sources (54), Payroll Admin losing `attendance:read` (56), the undo window rules (72)

## Not in Phase 2

Kept out on purpose — P2/P3 items the §18 Phase 2 deliverables do not list, or items that need a later phase:

- **Attendance:** ATT-005 selfie with liveness (P2; D-12), ATT-009 overtime (P2), ATT-010 field attendance (P2), ATT-013 anomaly warnings (P3; "anomalies" are Phase 5). Late-count deductions unless 44 decides otherwise.
- **Leave:** LVE-008 sandwich rule (P2; legal review per jurisdiction), LVE-010 policy simulation (P2; 59 builds only AU-03's year-end simulation), LVE-011 compensatory off (P2). NT-10 (P3).
- **Lifecycle:** ONB-003/004/005/007/008/010/011, AU-06, AU-08, AU-09, NT-18, NT-22 (P2, Phase 4); ONB-009 final settlement (needs payroll, Phase 3).
- **Other modules:** TSK-001…005 (P2), RPT-002 and RPT-A4 (P2), ENG-001 polls and surveys (P2), HRO-006 (P2), NTF-004 WhatsApp/SMS (P2 — NT-07's MSG channel waits for it), DOC-003 letters and HRO-005's letter generation (Phase 3), UF-C detectors (Phase 5), UF-L (P2), UF-M payslip explainer (Phase 3), UF-N (P2).
- **Payroll-dependent:** the payslip card (66), AC-05, the payslip part of AC-07, money in loss-of-pay (D-4) — Phase 3.
- **Not scheduled by the PRD:** global search (§10 design rule 4) has no requirement ID or phase — raise with Aditya before building it.

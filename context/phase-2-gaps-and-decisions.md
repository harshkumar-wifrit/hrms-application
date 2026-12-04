# Phase 2 Gaps and Decisions

Analysis document, 2026-12-02. Lists blockers, conflicts between specs (or between a spec and the PRD), missing requirements and settings, validation and versioning gaps, legal review items, dependencies on Phase 1, and decisions awaiting approval. Specs 44–76 were compared against the PRD and the current architecture.

- **Nothing here is decided.** A "Proposal" column is a suggestion for the decider, not a resolution. Decisions are recorded in [decisions-made.md](decisions-made.md) (section "Phase 2 kickoff", P2K-1…P2K-8) **only when someone decides them, with a name and a date**. This analysis did not edit that file or any spec.
- **Scope:** no item here expands Phase 2 scope. Anything that would is in §C or in the inventory's "Suggested enhancements" (E-1…E-10), marked not approved.
- G-numbers are cited by the other analysis documents: [requirements](phase-2-requirements.md), [settings inventory](phase-2-settings-inventory.md), [client requirements](phase-2-client-policy-requirements.md), [questionnaire](phase-2-client-questionnaire.md), [test data](phase-2-test-data-requirements.md).

## Summary

| Category | Count | Items |
|---|---|---|
| **A. Must resolve before Phase 2 implementation** | 6 | G-01 – G-05, G-08 |
| **B. Must resolve before the affected feature** | 43 | G-06, G-07, G-09 – G-49 |
| **C. Can be deferred** | 16 | C-1 – C-16 |
| of which **conflicts** (spec vs spec, spec vs PRD, spec vs schema) | 13 | listed in §4 |
| of which **missing configuration capabilities** | 9 | listed in §5 |

---

## A. Must resolve before Phase 2 implementation

| # | Gap | Type | Why it blocks | Proposal | Decides |
|---|---|---|---|---|---|
| G-01 | **Phase 1 is not formally accepted.** Spec 42 is verified locally. Owner sign-offs, GitHub CI, the Neon runs and a backup/restore rehearsal are open (`spec-42-progress.md`) | Phase 1 dependency | Phase 2 README: "Building 45+ starts only when spec 42 is green". PRD §18: each phase ends at a gate | Close the remaining spec 42 items | Aditya |
| G-02 | **Specs 40–41 (and the 42–43 work) are uncommitted** on `feature/40-self-service-requests` | Phase 1 dependency | Phase 2 branches (`feature/NN-…`) must start from a `main` that contains them. Specs 60, 61 and 66 build on spec 40, and 58 and 72 build on 41 | Commit and merge after the gate passes, with the user's permission | Developer + Aditya |
| G-03 | **No pilot named (D-2), no policy document received.** P2K-1 (synthetic stand-in) is proposed, not signed | Open decision | PRD §18: Phase 2 depends on "real policy documents from the pilot customer". Spec 44 tests 1–2 cannot pass | Name the pilot and start the intake with the [questionnaire](phase-2-client-questionnaire.md). Otherwise sign P2K-1 explicitly. The gate (76) still needs a real pilot month either way | Aditya |
| G-04 | **Whether specs that carry no pilot policy may start before the intake closes.** Spec 45 (notifications) uses no client rule. Spec 44 §5 lets the intake edit each spec "before it is started", which allows starting spec by spec | Open decision | Without it, all of 45+ waits for the full intake | Allow 45 to start once G-01/G-02 close and G-06 is signed. Start 46–63 only after their documents are mapped (see client requirements §6) | Aditya |
| G-05 | **Placeholder defaults vs a tenant's own policy.** Specs 46, 47, 50, 54 and 57 seed "placeholder until reviewed" defaults. None says whether a tenant can process attendance, accrue leave or compute notice **on placeholders** before publishing its own versions | Missing requirement (cross-cutting) | Placeholder values could silently decide a real company's pay inputs (loss of pay, balances). That conflicts with policy independence (spec 44 §6) and principle 1 | Proposal: a module refuses to process, or shows a blocking setup checklist, until the tenant has published its own version of each required policy type. Placeholders stay visible as "placeholder until reviewed". Needs owner approval and an edit to 50/57 before they start | Aditya |
| G-08 | **What "on probation" and "confirmed" mean.** The confirm/extend workflow (ONB-005) is P2 and not built. Spec 46 sets `probationEndDate` and clears it on a `confirmation` event. Specs 47 (notice), 57 (eligibility) and 59 (accrual "until the confirmation event") all depend on it. Nothing says what happens when the end date passes with no confirmation event | Missing requirement / conflict risk | Affects four specs in the first two tracks. A different answer per spec would give inconsistent results | Proposal: define one function (`isOnProbation(employee, date)`) in 46, with the rule taken from the client (questionnaire O3–O4): either "until a confirmation event" or "until `probationEndDate`". Record it as a decision | Aditya + client |

## B. Must resolve before the affected feature

| # | Spec | Gap | Type | Proposal (not decided) | Decides |
|---|---|---|---|---|---|
| G-06 | 45 | Which notification types are `urgent`, `normal`, `low` (README "needs sign-off") | Open decision | Sign off the starting set in spec 45 | Aditya |
| G-07 | 50, 53, 55, 62 | **Status vocabulary undefined.** Specs 50 and 53 treat `missing_punch` and `short_hours` as day statuses (NT-07 "has `missing_punch`, `short_hours`"). The schema enum has neither. Spec 51's test treats `late` as a status, while spec 62 says LOP never comes from "a flag alone (late…)". It is unclear which outcomes are statuses and which are flags | **Conflict** (spec vs schema, spec vs spec) | Fix the status list and the flag list in spec 50 before it starts (e.g. status = present/half_day/absent/leave/holiday/weekly_off/missing_punch; flags = late, early_exit, short_hours, …), and say what spec 55's "one status vocabulary" shows | Developer → Aditya sign-off |
| G-09 | 46, 47 | `probation_period` and `notice_period` list scopes "entity, branch, group" **without `none`**. Spec 47's own example says "Notice period v2, 60 days, company-wide" | **Conflict** (spec text vs spec test) | Add `none` to both before 46/47 start | Developer (spec edit) |
| G-10 | 46 | Probation length is in **months only**. Notice allows days or months | Missing setting (possible) | Keep months unless the client uses days (questionnaire O2). Then extend like `notice_period` | Client answer → spec edit |
| G-11 | 49, 50 | **Rotation `off` steps vs the `weeklyOffs` pattern.** Spec 50 says `isWeeklyOff` comes from the rules "unless a roster override says otherwise". It does not say what happens when a rotation's own `off` step disagrees | **Conflict** | Define the precedence in 50: roster override > rotation `off` step > rules pattern (or the reverse), per the client's rotation practice (questionnaire C3) | Developer + client |
| G-12 | 49 | **Legacy `Shift` placeholder values** (`graceMinutes` 15, `halfDayMinutes` 240, "General" 09:00–18:00). The migration turns `Shift` rows into versions but does not say whether these become **per-shift overrides** | Versioning / policy-independence gap | Migrate without overrides (grace and half-day come from `attendance_rules`), and state it in 49 | Developer (spec edit) |
| G-13 | 49, 53 | No rule for an employee with **no assignment, no branch default and no company default shift**. Also employees with **no branch** (`branchId` is nullable): calendar = company default, zone = tenant, fence = none | Missing validation | Require a company default shift before the attendance module processes (ties to G-05), and state the no-branch fallbacks in 48/49/52 | Developer + Aditya |
| G-14 | 49, 54, 56, 57, 72 | Five decisions the specs say must be logged when built: branch time zones (49), `approvePermission` (54), Payroll Admin losing `attendance:read` (56), `publishPermission` (57), undo window (72) | Open decisions (process) | Log each in `decisions-made.md` in its spec's commit | Developer |
| G-15 | 50 | **Validation between thresholds not stated:** `halfDayMinutes` ≤ `fullDayMinutes`, `halfDayIfLateBeyondMinutes` vs `graceMinutes`, rounding step > 0, nth-weekday range | Missing validation | Add Zod refinements to the `attendance_rules` schema in 50 | Developer |
| G-16 | 50 | **Outcome when late beyond `halfDayIfLateBeyondMinutes` but full hours worked**, and how late + short hours combine. The case table lists "late beyond the half-day limit" without saying the result | Unclear calculation: **NEEDS DECISION** | Take the client's rule (questionnaire E3–E4). Write the expected outputs into the case table before 50 starts | Client + domain expert |
| G-17 | 50 | Rules that read like automatic penalties (e.g. "3 lates = half day") need an explicit decision. None is built by default (coverage §4) | Open decision | Decide per written rule once documents arrive | Aditya |
| G-18 | 50, 59, 62, 76 | **No domain expert named** to review the evaluator, accrual, pro-rata, year-end and LOP case tables (§17 release gate) | Missing requirement | Name the reviewer before the 50 case table is written | Aditya |
| G-19 | 52 | D-12 counsel review for the pilot: purpose, notice text, retention | Legal review | Required before switching 52 on (not before building it) | Client counsel + Aditya |
| G-20 | 52 | **PRD AU-12 says "Dry-run report to an admin first time; log of counts".** Spec 52's retention job deletes, with a count, but has no first-run dry run | **Conflict** (spec vs PRD) | Add a first-run dry-run report to 52 | Developer (spec edit) |
| G-21 | 46, 51, 52, 73–75 | **Defaults or edit permissions not stated:** `webPunch` default (P3.13). Who edits `joiningFormDays` (T7) and the location notice (T11). Device interval and clock tolerance defaults (T12, T13). "SSO required" default (T18) | Missing settings detail | State each in its spec before it starts | Developer → Aditya |
| G-22 | 54 | `allowedKinds` list "confirmed in 44". How an **"on duty outside the office"** request is evaluated (counts as present for the requested times?) is not stated | Unclear rule: **NEEDS DECISION** | Client answer (questionnaire G1). Add a case to the evaluator table | Client + developer |
| G-23 | 56 | Lock is manual. `lockAfterDays` only plans the date. Nothing says what happens if HR does not lock (reminders stop?), or whether an auto-lock is wanted | Open decision | Keep manual unless the client needs automatic locking (E-5) | Client + Aditya |
| G-24 | 56, 62 | **Inter-entity transfer mid-period.** Locks and snapshots are per entity, and one employee can appear in two entities' periods. Not addressed | Missing requirement | Define in 56/62: snapshot per entity covering the days the employee belonged to it | Developer + Aditya |
| G-25 | 53, 63, 69 | Phase 1 todos that affect Phase 2: **an exit does not end the leaver's reporting lines** (routing in 63, team scope in 69). **A tenant time-zone change leaves job schedules on the old zone** (nightly processing at 02:00, NT-07, digest) | Phase 1 dependency | Fix or explicitly accept before 53/63/69 | Developer + Aditya |
| G-26 | 62 | Snapshot "one row per **active** employee". Employees who **exited or joined during the period** need their days too for the final or first pay | Missing requirement | Snapshot every employee with at least one day of employment in the period | Aditya (payroll input) |
| G-27 | 48–50 | **Branch has no state field** (only free-text address), but PRD §13 shops and establishments rules are per state (coverage §6b) | Missing setting | Enhancement E-1, or record the state in the coverage matrix only. Owner choice | Aditya |
| G-28 | 48 | **Half-day holidays** and **substitute holidays** (holiday on a weekly off) are not modelled | Missing setting (conditional) | Only if the client's list has them (questionnaire C4, D5): §5 exception, extend 48 | Client → Aditya |
| G-29 | 57, 59 | **NT-11 uses "the policy's window" and "the policy's threshold"**, but `leave_rules` defines neither (PRD §16 NT-11: "per policy window") | **Missing configuration** (spec vs spec) | Add `lowBalanceThreshold` and `expiryWarningDays` per type to `leave_rules` in 57 | Developer (spec edit) |
| G-30 | 57, 59 | **Leave-year start month is a `leave_rules` key with branch and group scope**, but year-end runs "at each leave-year end **per entity**". PRD AU-03 says "fiscal year end". Two branches of one entity could have different leave years | **Conflict** | Restrict the leave-year key to `none`/entity scope, or make year-end per resolved leave year. Decide in 57 | Developer + Aditya |
| G-31 | 57, 59 | **Pro-rata details not specified:** the "by days" formula (calendar days in the year?). Whether the cut-off day itself is included ("after the 15th"). How a monthly accrual treats a mid-month joiner. Accrual for hour-unit types | Unclear calculation: **NEEDS DECISION** | Client worked examples (questionnaire L2–L3). Domain-expert cases in 59 | Client + domain expert |
| G-32 | 59 | **Negative (overdraft) balance at year-end**: carried, deducted or written off. Not stated | Unclear calculation: **NEEDS DECISION** | Client answer (M4) | Client + Aditya |
| G-33 | 50, 57, 60, 62 | **Hour-unit leave and the day evaluator:** how hours of leave become `leaveFraction` and `payableFraction`. Not stated | Unclear calculation: **NEEDS DECISION** | Define in 50/57 (e.g. hours ÷ the shift's full-day minutes), only if the client has hourly leave (I2) | Developer + domain expert |
| G-34 | 59 | Claw-back of a yearly grant on exit before Phase 3 (README sign-off list) | Open decision | Keep "no claw-back" until PAY-011 | Aditya |
| G-35 | 48, 59, 60 | **P2K-4 / PR-2: protect approved leave.** Spec 48 re-evaluates approved leave on `holiday.changed` (F-15), and spec 59 posts automatic `policy_adjustment` (F-16) | **Conflict** (proposal vs specs) | Decide before 48 starts. If approved, edit 48/60 first | Aditya |
| G-36 | 65 | `ackDueDays` is stored, but reminders are fixed at 3 and 7 days (PRD NT-13), and nothing uses the due date | **Conflict** (internal) | Use `ackDueDays` for overdue status in the completion report and keep NT-13 timing, or drop the field | Developer (spec edit) |
| G-37 | 47, 48, 61, 64, 68, 75 | Owner sign-offs listed in the Phase 2 README: retract an accepted resignation (47) · leave module code, Q-3 (48) · optional holidays need no approval, F-11 (48) · colleagues see leave only as "away" (61) · announcements in-app only (64) · `report.scheduled` type citing AU-13 (68) · trusting the provider's MFA claim, and group claims granting no roles (75) | Open decisions | Decide each before its spec | Aditya |
| G-38 | 67, 68, 70 | **D-9** minimum group size (spec 67 defers suppression, but RPT-A3 absenteeism by small team can expose one person). **D-10** headcount definition. **No employment-type field**, so contractors cannot be labelled | Open decisions + missing data | Decide D-9 and D-10 before 67. Employment type is E-4 (not approved) | Aditya |
| G-39 | 67, 68, 76 | **RPT-A1, A2, A3, L1, O1, O2 have no rows** in `prd-traceability.md`, but spec 76 §14 needs every Phase 2 ID tracked | Traceability gap | Add the six rows (status Not started, planned 67/68) in a documentation commit, or in spec 67's commit | Developer |
| G-40 | 46 | Traceability row **TSK-001 says "planned 46"**, but spec 46 builds only TSK-006 and says TSK-001 is P2 and not built | Traceability conflict | Clear "planned 46" from TSK-001 in the next traceability edit | Developer |
| G-41 | 73, 74 | **Q-1** devices decide whether 73–74 are built and the adapter order. Phase 1 todo: the receiver must resolve serials through `normalizeSerialNumber()` | Open decision + Phase 1 dependency | Client IT answer (section T) | Client IT + Aditya |
| G-42 | 75 | **SSO demand** decides whether 75 is built | Open decision | Client answer (section U) | Client IT + Aditya |
| G-43 | 76 | **D-8** real volumes replace §14 assumptions | Open decision | Client answer (W4) | Client IT + owner |
| G-44 | 51, 60, 66, 71 | **Q-2** persona interviews (5–8) "before Phase 2 screens are frozen". None done or booked | Open requirement | Book before the first screen-heavy specs (51, 60, 66). A finding is written into the spec first | Aditya |
| G-45 | 56 | **NT-09 timing:** PRD §6.6 says "three days before month-end", §16 says "three days and one day before the lock". Spec 56 chose §16 | **Conflict** (PRD vs PRD), resolved in spec, unconfirmed | Confirm spec 56's choice | Aditya |
| G-46 | 46, 47, 50, 54, 57 | Counsel review of seeded defaults (labour codes "in transition"), statutory leave entitlements as configuration, shops and establishments per branch state | Legal review | Schedule counsel review (coverage §6a, §6b) | Aditya + counsel |
| G-47 | 50, 57, 60 | **No validation that a request or rule refers to an employee's own calendar** when leave crosses a transfer date (calendar per date). Specs imply it ("from the employee's own calendar") but have no test | Missing test | Add a transfer-during-leave case to 60's tests | Developer |
| G-48 | 47 | Spec 47's "Depends on" does not list **44**, yet its notice defaults and approvers come from the intake (D7, D9). 46 and 48 do list 44 | Dependency gap | Add 44 to 47's "Depends on" when 44 §5 edits specs | Developer (spec edit) |
| G-49 | 62 | The CSV columns are fixed by the spec. The pilot's payroll tool may need a different layout (D17) | Missing requirement (conditional) | Compare with the client's sample. A column mapping would be a §5 exception | Client payroll → Aditya |

## C. Can be deferred (outside approved Phase 2 scope)

| # | Item | Where it stays |
|---|---|---|
| C-1 | Overtime by rule (ATT-009) and compensatory off (LVE-011) | P2K-8. Spec 50 accrues nothing |
| C-2 | Sandwich leave (LVE-008) | Exception + legal review if the client has it |
| C-3 | Selfie with liveness (ATT-005), field attendance (ATT-010), anomaly warnings (ATT-013) | D-12, later phases |
| C-4 | General policy simulation (LVE-010) | Spec 59 builds the year-end one only |
| C-5 | Probation confirm/extend workflow and reminders (ONB-005, NT-18) | Phase 4 |
| C-6 | Exit clearance, interview, settlement trigger, letters, access revocation (ONB-007…011, AU-08, AU-09) | Phase 3/4 |
| C-7 | Encashment payout and proration method (PAY-011, D-4) | Phase 3 |
| C-8 | Manual tasks (TSK-001…005) | P2 |
| C-9 | WhatsApp/SMS channel (NTF-004), NT-07's MSG channel | P2 |
| C-10 | NT-10 "leave starting tomorrow" | P3 |
| C-11 | Custom report builder (RPT-002), RPT-A4 | P2 |
| C-12 | Aggregate suppression (D-9 mechanism) | First report with salary, ratings or surveys (Phase 3) |
| C-13 | Starter templates (PR-1, P2K-5), legal warnings (PR-3, P2K-7), multiple groups (PR-4, P2K-6) | Proposals, not approved |
| C-14 | Enhancements E-1…E-10 (inventory §11) | Not approved |
| C-15 | Global search (§10 design rule 4) | No PRD ID or phase. Raise with Aditya first |
| C-16 | Payslip card on the employee home, AC-05, payslip part of AC-07 | Phase 3 |

---

## 4. Conflicting business rules (summary)

| # | Conflict | Between | Gap |
|---|---|---|---|
| 1 | Status vs flag for `late`, `missing_punch`, `short_hours` | 50/51/53/62 vs schema enum | G-07 |
| 2 | Scope `none` missing but "company-wide" used | 46/47 text vs 47 test | G-09 |
| 3 | Rotation off days vs weekly-off pattern | 49 vs 50 | G-11 |
| 4 | Legacy shift grace/half-day values vs policy independence | schema vs 44 §6 | G-12 |
| 5 | Retention job without the first-run dry run | 52 vs PRD AU-12 | G-20 |
| 6 | NT-11 window and threshold referenced but not defined | 59 vs 57 | G-29 |
| 7 | Branch/group-scoped leave year vs per-entity year-end ("fiscal year end") | 57 vs 59 vs PRD AU-03 | G-30 |
| 8 | Approved leave re-evaluated / automatic policy adjustment vs PR-2 | 48, 59 vs P2K-4 | G-35 |
| 9 | `ackDueDays` vs fixed 3/7-day reminders | 65 internal | G-36 |
| 10 | Report IDs missing from traceability | 67/68 vs `prd-traceability.md` | G-39 |
| 11 | TSK-001 "planned 46" | traceability vs 46 | G-40 |
| 12 | NT-09 "three days before month-end" vs "before the lock" | PRD §6.6 vs §16 | G-45 |
| 13 | Probation meaning without a confirmation workflow | 46 vs 47/57/59 | G-08 |

## 5. Missing configuration capabilities (summary)

| # | Capability | Gap |
|---|---|---|
| 1 | NT-11 low-balance threshold and expiry warning window | G-29 |
| 2 | `none` scope for probation and notice | G-09 |
| 3 | Probation in days | G-10 (conditional) |
| 4 | Branch state | G-27 |
| 5 | Half-day and substitute holidays | G-28 (conditional) |
| 6 | Company default shift as a required setting | G-13 |
| 7 | Defaults and editors for `webPunch`, joining-form window, location notice, device interval and tolerance, SSO required | G-21 |
| 8 | Payroll export column mapping | G-49 (conditional) |
| 9 | Employment type for headcount labelling | G-38 (E-4) |

## 6. Policy versioning gaps

- **Placeholders governing real data** before a tenant publishes its own version (G-05).
- **Legacy `Shift` values** entering the versioned shift model (G-12).
- **Approved leave vs later policy, holiday or calendar versions** (G-35, P2K-4).
- **Leave year changing by scope** while year-end is per entity (G-30).
- **Version of the location notice** is stored with each acknowledgement (spec 52), and the **statement version** with each policy acknowledgement (spec 65). Both are covered. No gap.
- Every other Phase 2 policy type follows spec 33 unchanged (AC-03 tests in 50, 53, 57, 68).

## 7. Legal review required

Coverage §6 is the register: labour-code defaults (§6a), shops and establishments per branch state (§6b), employee monitoring (§6c), sandwich leave if present, statutory leave values. All are open and unscheduled (G-19, G-46). No statutory threshold is built into the product (PR-3 not approved).

## 8. Dependencies on Phase 1

| Dependency | State | Affects |
|---|---|---|
| Spec 42 gate accepted | **Open** (G-01) | All |
| Specs 40–43 committed and merged | **Open** (G-02) | 60, 61, 66 (40), 58, 72 (41), every route's OpenAPI entry (43) |
| Spec 41 validation runs synchronously (spec names a validation job) | Open (spec 42 item 8) | 48 (holiday CSV), 58 (opening balances), 73 (punch files) |
| `PeriodLock` / `isDateLocked` exist, nothing writes them | Ready | 56 is the first writer |
| `group` scope exists, no group table | Ready | 50 adds it |
| `NotificationPreference.quietFrom/To` unread | Ready | 45 |
| Exit does not end reporting lines. Time-zone change leaves job schedules | Open todos | G-25 |
| Disabled login does not reroute approvals | Open todo | Closed by 63 |
| Retention purge needs its own grant past the immutability trigger | Open todo | 52 deletes `PunchLocation` only (a separate table), so `PunchLog` keeps its protection |
| `normalizeSerialNumber()` for the receiver | Open todo | 73 (G-41) |
| Managers hold no `document:*` grant for their own documents | Open todo | Evidence (54) and certificates (60) rely on spec 36 access rules. Check before 54 |

## 9. Tenant-isolation risks to watch

Each mitigation is in the approved specs. The risk is in implementing it, and spec 76 §4 tests it.

| # | Risk | Where | Mitigation in the specs |
|---|---|---|---|
| TI-1 | New tables missing `tenantId`, the RLS policy or grants | every new table (~35) | Spec 23 checklist. README standing rule |
| TI-2 | Per-tenant scheduled jobs running outside their tenant context, or iterating tenants with the platform client and writing tenant rows | 45, 46, 52, 53, 56, 59, 63, 64, 65, 68, 74 | Spec 29: tenant jobs run inside the tenant's context. 76 sweeps job types |
| TI-3 | Idempotency keys unique globally instead of per tenant (one tenant's key blocking another, or leaking existence) | punches, ledger, imports, digests | Specs say "unique per tenant". Test TD (§3 item 3) |
| TI-4 | Unauthenticated `/iclock/*` mounted before session middleware, using the platform client | 73 | Serial lookup through the registry. Unknown serial refused, rate-limited |
| TI-5 | Cross-module services called with an id from another tenant | `scheduleFor`, `holidayFor`, `balanceOf`, `isAway` | Services use the scoped client. Module-boundary lint (76 §11) |
| TI-6 | Report links and exports opened by the wrong tenant or a user without access | 67, 68 | Sign-in link, recipient's own scope, skip and log |
| TI-7 | Full-text search across tenants | 65 | RLS on the search query. Isolation test |
| TI-8 | The geofence retention delete grant widening beyond `PunchLocation` | 52 | DELETE grant on that table only |
| TI-9 | Imports referencing another tenant's codes | 48, 58, 73 | Lookups through the scoped client |
| TI-10 | Another tenant's ids answering 403 instead of 404 | all new routes | Standing rule. Sweep in 76 |

## 10. Decisions awaiting approval (register)

| Source | Items |
|---|---|
| `decisions-made.md` → Phase 2 kickoff | D-2, D-8, D-9, D-10, D-12, Q-1, Q-2, SSO (open). P2K-1 (proposed deviation). P2K-4 (proposed, needs business approval). P2K-5, P2K-6, P2K-7 (proposals) |
| Phase 2 README "Needs sign-off" | G-06, G-34, G-37 |
| Found in this analysis | G-05, G-08, G-11, G-12, G-13, G-16, G-18, G-22, G-23, G-24, G-26, G-27, G-30, G-31, G-32, G-33, G-36, G-45 |
| Documentation fixes (no decision needed, developer) | G-09, G-14, G-15, G-20, G-21, G-29, G-39, G-40, G-47, G-48 |

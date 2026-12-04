# Phase 2 Policy Coverage Matrix

Spec 44 §2 and §4. One row per pilot rule → the configuration that expresses it (spec, policy type, key, value), or **"exception"** with a proposal. Mitigates PRD risk R-03: "collect real policies from the pilot early, **extend the engine by configuration before code**, keep an exceptions list". Nothing is hardcoded for the pilot (PRD principle 1).

> **Status (2026-12-02): intake not started.** No pilot is named ([pilot.md](pilot.md), D-2 open) and no policy document has been received, so §3 has no rule rows yet. §2 (the configuration each rule can map to), the conditional exceptions in §5 and the counsel review list in §6 come from specs 46–63 and the PRD, so they are ready when the documents arrive.
>
> Spec 44 testing items 1 and 2 (every rule mapped, every exception resolved) **cannot pass until the documents are received.**

> **Phase 2 analysis (2026-12-02):** [complete requirements](phase-2-requirements.md) · [settings inventory](phase-2-settings-inventory.md) (every configurable item, IDs T/E/B/G/SH/EMP/P/C) · [client policy requirements](phase-2-client-policy-requirements.md) (extends §1 with D11–D21) · [client questionnaire](phase-2-client-questionnaire.md) · [test data requirements](phase-2-test-data-requirements.md) · [gaps and decisions](phase-2-gaps-and-decisions.md) (G-01…G-49; nothing decided). This file stays the intake register.

> **Policy independence (spec 44 §6).** Every value in §3 is configured in the **pilot's tenant only**, as that tenant's own policy versions, calendars, shifts and templates. No pilot value becomes a built-in default, a seed or a constant; the defaults in §6a are neutral placeholders awaiting counsel, not the pilot's numbers. A configuration extension made for a §5 exception is available to every tenant with a neutral default. Spec 33's versioning and effective dates apply to the pilot's policies unchanged.

## 1. Document intake

| # | Document (spec 44 §2) | Feeds specs | Status |
|---|---|---|---|
| D1 | Attendance policy: shift times, grace, late and half-day rules, break rules | 49, 50 | Not received |
| D2 | Weekly offs per branch | 50 | Not received |
| D3 | Regularization rules and monthly cap | 54 | Not received |
| D4 | Attendance cut-off and lock dates | 50 (`attendance_period`), 56 | Not received |
| D5 | Leave policy: types, eligibility, accrual, pro-rata, probation limits, carry-forward, expiry, encashment, notice, document rules | 57, 58, 59, 60 | Not received |
| D6 | Holiday lists per location (mandatory, optional, floating) | 48, 57 | Not received |
| D7 | Notice periods (by stage and by contract) | 47 | Not received |
| D8 | Onboarding checklist | 46 | Not received |
| D9 | Who approves leave, regularization and resignation | 39 chains, 47, 54, 60, 63 | Not received |
| D10 | Probation period | 46 (`probation_period`) | Not received |

Documents are kept **outside the repository**. Only the rules extracted from them are recorded here, without employee names or codes (spec 44 testing item 5).

## 2. Configuration available (mapping targets)

What specs 46–63 already let a tenant configure. A pilot rule that fits one of these is mapped, not coded.

| Area | Spec | Policy type / setting | Keys |
|---|---|---|---|
| Probation | 46 | `probation_period` (entity, branch, group) | months |
| Joining form | 46 | tenant setting | `joiningFormDays` |
| Onboarding checklist | 46 | onboarding templates (`onboarding:configure`) | items, owner (manager / role pool / named), due offset |
| Notice period | 47 | `notice_period` (entity, branch, group) + `Employee.noticePeriodOverride` | probation length, confirmed length, each in days or months |
| Resignation approval | 47, 39 | approval chain `resignation` | default: reporting manager → HR Admin |
| Holidays | 48 | `HolidayCalendar` per year, assigned to branches; company default | mandatory / optional days, `optionalAllowance` |
| Floating holidays | 57 | leave type, category `floating_holiday` | annual allowance, carry-forward |
| Shifts | 49 | `Shift` / `ShiftVersion`, rotation patterns, `ShiftAssignment`, branch default shift | fixed / flexible (`requiredMinutes`, `coreStart`), crossing midnight |
| Attendance rules | 50 | `attendance_rules` (none, entity, branch, group; per-shift overrides) | `graceMinutes`, `halfDayIfLateBeyondMinutes`, `earlyExitGraceMinutes`, `fullDayMinutes`, `halfDayMinutes`, `rounding`, `breakMode`, weekly-off pattern (e.g. Sunday + 2nd and 4th Saturday), `geofence` |
| Employee groups | 50 | `EmployeeGroup` (one per employee per date) | policy scope `group` |
| Attendance period | 50 | `attendance_period` (none, entity) | `cycleStartDay` (1–28), `lockAfterDays` |
| Missing-punch notice | 53 | tenant setting | `missingPunchNoticeAt` |
| Regularization | 54 | `regularization` (none, entity, branch, group) | `monthlyCap`, `allowedKinds`, `maxDaysBack`, `evidenceRequiredFor`, `advisoryThresholdPercent` |
| Regularization approval | 54, 39 | approval chain `regularization` | approvers hold `attendance:approve` |
| Location capture | 52 | `locationCaptureEnabled`, `Branch.geofenceRadiusMeters`, `maxAccuracyMeters`, `punchLocationRetentionDays` | off by default; D-12 |
| Leave types | 57 | `LeaveType` | category, paid, unit (day / hour) |
| Leave rules | 57 | `leave_rules` (none, entity, branch, group) | eligibility (gender, minimum tenure, probation allowed / not / capped), application (half day, minimum notice, maximum days back, maximum consecutive, document beyond N days), balance (overdraft, `block` / `convert_to_unpaid`), accrual (none / yearly / monthly X on day D, pro-rata method and cut-off, rounding, probation behaviour), year start month, carry-forward cap, expiry after N months, lapse / encashable up to N |
| Opening balances | 58 | import kind `leave_opening_balance` | employee code, type, balance, as-of date |
| Leave approval | 60, 39 | approval chain `leave`, `leave_cancellation` | default: reporting manager; approvers hold `leave:approve` |
| Approver away / SLA | 63, 38 | chain step `slaHours`, delegation | working-day SLA counting |

## 3. Pilot rules

One row per rule in the pilot's documents. **Status** is `mapped` (configuration names spec, type, key and value) or `exception` (see §5). No row may be "unmapped".

| # | Rule (as written in the document, without personal data) | Doc § | Maps to (spec · type · key = value) | Status |
|---|---|---|---|---|
| — | *No documents received yet* | — | — | — |

## 4. Rules that read like automatic penalties

Spec 44 §2; PRD principle 2, §1 ("treat every algorithmic flag as a warning … never an automatic penalty") and assumption A-6. A written company rule applied as configuration is not an algorithmic flag, but it is **decided explicitly, never assumed**. Phase 2 specs build no such rule unless the decision says so.

| # | Rule (e.g. "three late marks make a half-day deduction") | Doc § | Decision | Decided by / date |
|---|---|---|---|---|
| — | *None yet: no documents received* | — | — | — |

Phase 2 as specified contains no cumulative penalty: `halfDayIfLateBeyondMinutes` (50) judges a single day by its own punches, and the regularization advisory list (54) changes no status, pay or balance.

## 5. Exceptions

A pilot rule with no configuration slot. Each one is resolved **before the spec that owns it starts**: by extending configuration in that spec (preferred, OBJ-2) or by a deviation signed off by Aditya and logged in `decisions-made.md`.

### 5a. Confirmed exceptions

| # | Pilot rule | Owning spec | Proposal | Resolution |
|---|---|---|---|---|
| — | *None yet: no documents received* | — | — | — |

### 5b. Known gaps to check against the documents

These are not pilot rules. They are places where Phase 2 deliberately builds nothing. If the pilot's documents contain one of them, it moves to 5a.

| Gap | Why there is no slot | If the pilot has it |
|---|---|---|
| Sandwich leave (LVE-008, P2) | Not built; spec 57 counts no weekly offs or holidays inside a request | Exception with "legal review per jurisdiction" (PRD wording; spec 44 §4) |
| Cumulative lateness deductions (e.g. "three lates = half day") | No configuration slot, by design (§4) | Explicit decision in §4 first. If the decision is to build it, configuration added to spec 50 |
| Selfie capture at punch (ATT-005, P2) | Not built (D-12) | Exception and a D-12 decision |
| Location-based approval steps (APR-001) | The spec 39 condition language has one comparator per step and no location step | Configuration extension in spec 63 or 39 |
| Notice that differs by contract type, not stage | `notice_period` varies by stage and scope; per-employee override only | Use `group` scope, or extend spec 47 |
| Leave encashment payout | Recorded by 59 (`LeaveEncashment pending_payroll`); paid in Phase 3 (PAY-011) | No change in Phase 2 |

## 6. Legal and compliance review list (spec 44 §4, PRD §13)

### 6a. Defaults Phase 2 seeds: for counsel

PRD §13 "India's labour codes — in transition": "review wage definition, notice, working hours and leave provisions before finalizing payroll and attendance defaults". **Each default's description in the product says "placeholder until reviewed" until counsel confirms it**, and the owning spec must implement that wording.

| Spec | Policy type / setting | Default | Labour-code area | Review status |
|---|---|---|---|---|
| 46 | `probation_period` | Neutral placeholder (not the pilot's value; the pilot's is configured in its own tenant) | Working conditions / probation | Placeholder until reviewed |
| 46 | `joiningFormDays` | 30 | — (product setting) | Placeholder until reviewed |
| 47 | `notice_period` (probation, confirmed) | Neutral placeholder (not the pilot's value; the pilot's is configured in its own tenant) | Notice | Placeholder until reviewed |
| 47 | `resignation` chain | Reporting manager → HR Admin | — | Placeholder until reviewed |
| 48 | Optional holidays need no approval | No approval (entitlement) | Holidays (state rules) | Placeholder until reviewed |
| 50 | `attendance_rules` (grace, half-day, full-day, rounding, breaks, weekly offs) | Placeholders | Working hours, weekly rest | Placeholder until reviewed |
| 50 | `attendance_period` (cycle start, lock after) | Placeholders | Wage period | Placeholder until reviewed |
| 52 | `geofenceRadiusMeters` / `maxAccuracyMeters` / `punchLocationRetentionDays` | 200 / 100 / 90 days | Employee monitoring (D-12) | Placeholder until reviewed |
| 54 | `regularization` (`monthlyCap`, `allowedKinds`, `maxDaysBack`, `advisoryThresholdPercent` = 20) | Placeholders | Working hours | Placeholder until reviewed |
| 57 | `leave_rules` for each seeded type (eligibility, accrual, carry-forward, expiry, encashment, overdraft 0) | Placeholders | Leave provisions | Placeholder until reviewed |
| 57 | Statutory leave (maternity and similar) entitlements | Configuration with counsel-confirmed defaults, **never constants** | Statutory leave | Placeholder until reviewed |

### 6b. State shops and establishments

PRD §13: "working hours, weekly offs and holiday lists must be configurable per branch". Specs 48–50 make all three configurable per branch (`attendance_rules` branch scope, branch holiday calendars, branch default shift). Confirm per state once the pilot's branches are known:

| Branch state | Working hours | Weekly offs | Holiday list | Confirmed by |
|---|---|---|---|---|
| Open (no pilot) | — | — | — | — |

### 6c. Employee monitoring (location)

PRD §13: "purpose, proportionality, notice and retention must be agreed with counsel per customer". Required before spec 52 is switched on for the pilot (`locationCaptureEnabled` stays off by default):

| Item | Agreed value | Confirmed by / date |
|---|---|---|
| Purpose | Open | — |
| Notice text shown to employees | Open | — |
| Retention (PRD §11 assumption: 90 days) | Open | — |

## 7. Spec adjustments

Each Phase 2 spec the intake changes is edited **before it is started**, and `features/phase-2/README.md`'s order and "Depends on" lines are updated if needed.

| Spec | Change | From rule # | Date |
|---|---|---|---|
| — | *None yet: no documents received* | — | — |

## 8. What a company can configure, and what is fixed

Added 2026-12-02 (spec 44 §6). Every behaviour that Phase 2 specs 46–63 define falls into one of four kinds. **These are behaviours as specified, not as built: no Phase 2 code exists yet.** A pilot rule that collides with a row in 8b or 8c is an exception (§5), never a silent change to the row.

### 8a. Company-configurable policies

Each company sets its own values, per scope, versioned and effective-dated (spec 33). The full key list is §2; in summary:

| Area | Spec | Configured as | Scope |
|---|---|---|---|
| Probation length | 46 | `probation_period` | entity, branch, group |
| Joining form window | 46 | `joiningFormDays` | tenant |
| Onboarding tasks | 46 | onboarding templates (versioned) | entity, department, designation, all |
| Notice period | 47 | `notice_period` + per-employee override | entity, branch, group, employee |
| Approval chains (leave, cancellation, regularization, resignation) | 39, 47, 54, 60, 63 | chain configuration, SLA hours, delegation | per request type |
| Holidays, optional allowance | 48 | `HolidayCalendar` per year, assigned per branch | branch, company default |
| Shifts, rotations, roster | 49 | `Shift` / `ShiftVersion`, `RotationPattern`, assignments, overrides | employee, branch default, company default |
| Branch time zone | 49 | `Branch.timezone` | branch |
| Attendance rules (grace, half-day, full-day, rounding, breaks, weekly offs, single punch, web punch, geofence mode) | 50 | `attendance_rules`; per-shift overrides | company, entity, branch, group, shift |
| Attendance period (cycle start, lock after) | 50 | `attendance_period` | company, entity |
| Missing-punch notice time | 53 | `missingPunchNoticeAt` | tenant |
| Location capture and radius | 52 | `locationCaptureEnabled`, radius, accuracy, retention | tenant, branch (off by default; D-12) |
| Regularization (cap, kinds, days back, evidence, advisory threshold) | 54 | `regularization` | company, entity, branch, group |
| Leave types | 57 | `LeaveType` (category, paid, unit) | tenant |
| Leave rules (eligibility, application, overdraft and excess handling, accrual, pro-rata, probation, leave year, carry-forward, expiry, encashment) | 57 | `leave_rules`, one block per type | company, entity, branch, group |
| Opening balances | 58 | import `leave_opening_balance` | employee |

### 8b. Fixed system safeguards (not configurable, by design)

These protect data integrity, tenant isolation or employees. A request to make one configurable is an architecture decision, not a policy mapping.

| Safeguard | Spec / source |
|---|---|
| Tenant isolation (scoped client + RLS); another tenant's record is 404 | CLAUDE.md, 23 |
| A published policy, shift or template version is never edited; a change is a new version from a date; recalculation uses the version valid on each date | 33, 46, 49, 50, 57 (AC-03, PLT-007) |
| Punch log, audit log, leave ledger, attendance-day revisions and input snapshots are append-only / immutable | 28, 53, 58, 62 |
| Leave balance is always the sum of ledger entries; every posting has an idempotency key | 58 (§11) |
| A locked period never changes; only an `attendance:lock` holder (HR) overrides, with a reason; the change becomes a queued post-lock adjustment | 56, 62 (AC-10) |
| No loss of pay, penalty or status change from a flag alone (late, out of fence, offline); the regularization advisory list changes nothing | 50, 54, 62 (PRD principle 2) |
| Nobody approves their own request; nothing auto-approves; escalation never approves; a rejection needs a comment | 37, 38, 63 |
| A reason is required for regularization, balance adjustment, last-day change, lock override and HR correction | 47, 54, 56, 58 |
| An HR correction (pinned day) is never overwritten by processing | 53 |
| Unverified bank details never reach payroll | 46 |
| Gender is never returned by an eligibility check; medical certificates are hidden from approvers without `field:medical:read` | 57, 60 |
| No overtime or compensatory off accrues from work on a holiday or weekly off | 50 (§6.6 "overtime never accrues without an approved rule and approval") |
| Year-end posting equals the simulation row for row; refused if data changed | 59 (AU-03) |
| Records are deactivated or closed, never deleted (leave types; a no-show is closed by an exit event) | 46, 57 |
| Location capture is off by default | 52 (D-12) |
| The day evaluator is pure: same inputs, same answer, everywhere | 50 |

### 8c. Fixed business behaviours that may need review

Fixed in the specs today, but a company could reasonably want them differently. Each is checked against the pilot's documents during intake; a conflict becomes a §5 exception (preferably resolved by adding configuration with a neutral default, spec 44 §2 and §6). **Listing a row here does not approve changing it.**

| # | Fixed behaviour | Spec | Why it may need review |
|---|---|---|---|
| F-1 | Day status precedence: HR correction > approved leave > holiday / weekly off > punch rules | 50 | Shown to admins, not configurable; some policies treat leave on a holiday differently |
| F-2 | Punches from different sources within 60 seconds merge into one | 50, 53 | The window is a constant |
| F-3 | Punch window: shift start − 4 h to shift end + 6 h | 53 | Long or split shifts may fall outside it |
| F-4 | A shift crossing midnight belongs to its start date | 49 | PRD §6.6 rule; listed for completeness |
| F-5 | Nightly processing at 02:00 tenant time over yesterday and the day before; on-demand reprocess at most 62 days | 53 | Device batches older than two days need an on-demand run |
| F-6 | Leave day count excludes weekly offs and holidays (no sandwich rule) | 57, 60 | Sandwich leave is deferred (LVE-008) |
| F-7 | Day-unit leave in steps of 0.5; hour-unit types in hours | 57 | Quarter-day or session rules elsewhere |
| F-8 | Leave categories are a fixed list (with `other`) | 57 | A category drives behaviour (e.g. `floating_holiday`); a new category needs code |
| F-9 | Notice runs from the day after submission; days are calendar days; months = same day N months later minus one day | 47 | Working-day notice or other conventions |
| F-10 | One open resignation per employee; no withdrawal after acceptance | 47 | Open question with Aditya (retracting an accepted resignation) |
| F-11 | Optional holidays need no approval | 48 | The spec itself says "check against the pilot's policy in 44" |
| F-12 | Optional-holiday picks can be cancelled only before the date | 48 | — |
| F-13 | Onboarding template: the most specific match wins (no merging) | 46 | Some companies combine department and designation lists |
| F-14 | A yearly leave grant is not clawed back on exit before Phase 3 | 59 | Open question with Aditya |
| F-15 | A `holiday.changed` event re-evaluates the day count of **pending and approved** leave | 48 | Conflicts with proposal PR-2 (§10) if that proposal is approved |
| F-16 | A mid-year `leave_rules` change posts one automatic `policy_adjustment` with the pro-rata difference | 59 | PRD §6.7 exception; transparent in the ledger, but automatic; see PR-2 |
| F-17 | An approver is "away" only on an approved full-day leave; half days do not count; nothing moves back when the leave ends | 63 | — |
| F-18 | Regularization cap counts pending + approved requests; one open request per day | 54 | — |
| F-19 | Notice timings: NT-07 next morning, once per day; NT-08 when exactly one request is left; NT-09 three days and one day before the planned lock | 53, 54, 56 | Timing is fixed; only the NT-07 hour is configurable |
| F-20 | `cycleStartDay` limited to 1–28; attendance periods and locks are per legal entity | 50, 56 | — |
| F-21 | Reopening a locked period is always allowed in Phase 2 | 56 | Phase 3 adds the payroll-lock condition |
| F-22 | Loss of pay: an absent working day = 1, a half-day absence = 0.5 | 62 | Money and proration are D-4, Phase 3 |
| F-23 | At most one employee group per employee per date | 50 | See §9a |

### 8d. Deferred functionality

Not in Phase 2. Moving any of these into Phase 2 is a scope change that needs the owner's approval.

| Item | PRD ID / priority | Where it stays | Note |
|---|---|---|---|
| Overtime calculation by rule, with approval | ATT-009, P2 | Not in the §18 Phase 2 deliverables; listed under "Not in Phase 2" in `features/phase-2/README.md` | **Unchanged 2026-12-02:** no Phase 2 scope expansion. Meanwhile spec 50 accrues nothing from holiday work |
| Compensatory off from overtime or holiday work | LVE-011, P2 | Same | **Unchanged 2026-12-02** |
| Sandwich leave | LVE-008, P2 | Same | Legal review per jurisdiction if the pilot has it (§5b) |
| Cumulative lateness deductions | — | Not built unless a §4 decision says so | §4 |
| Selfie capture; field attendance; anomaly warnings | ATT-005, ATT-010, ATT-013 | Later | D-12 for selfie |
| General leave-policy simulation | LVE-010, P2 | Later | Spec 59 builds only the year-end simulation |
| Probation confirm / extend workflow | ONB-005, P2 | Phase 4 | Spec 46 sets only the end date |
| Location-based approval steps | APR-001 extension | Not specified | §5b |
| Encashment payout; proration method | PAY-011, D-4 | Phase 3 | Spec 59 records `encashment_due` only |

## 9. Known limitations

### 9a. One employee group per employee per date

Spec 50 allows **at most one** `EmployeeGroup` membership per employee on a date (an exclusion constraint), and policy precedence is shift override > group > branch > entity > company. A company that classifies staff along two independent axes (for example "field staff" for attendance and "senior grade" for leave) cannot express both as groups at once.

- **2026-12-02: the existing group model is kept.** The group architecture does not change without approval.
- **Workarounds today:** combine the axes into one group ("field-senior"), or use branch or entity scope for one axis and the group for the other.
- **Possible future extension (not approved, not scheduled):** group *kinds* (e.g. `attendance`, `leave`) with one membership per kind per date, each policy type declaring the kind it reads. It keeps one answer per policy and the precedence order, but touches spec 33's resolver, spec 50's constraint and the policy screens, so it is an architecture change for the owner. If the pilot's documents need two axes, it is raised as a §5 exception first.

### 9b. Other limitations

The constants in §8c (F-2, F-3, F-5, F-7, F-8) are the main places where a company cannot adapt behaviour today. Each is reviewed against the intake, not changed in advance.

## 10. Proposals (not approved, not in Phase 2 scope)

Recorded for consideration. **None is approved, none changes an existing spec, and none is built until the owner approves it and the owning spec is edited first** (spec 44 §5). Each has a matching "Proposed" row in `decisions-made.md` → "Phase 2 kickoff".

### PR-1. Optional starter templates

- **Idea:** when a company is set up, HR may optionally start from a neutral, named starter set (e.g. "Five-day week, 9-hour shift") that copies ordinary, editable policy versions, calendars and shifts into that tenant. After the copy the company's policies are independent; changing a template never changes a tenant.
- **Constraints if approved:** templates are written from general practice, **never from one customer's documents**; every value says "placeholder until reviewed"; a template claims no legal compliance; starting from none is always possible.
- **Status:** proposal for future consideration. Not implemented, not in approved Phase 2 scope.

### PR-2. Protect approved leave from policy changes

- **Recommended approach:**
  1. Preserve approved leave history: an approved request keeps the day count, rule version and ledger debit it was approved with.
  2. Do not silently recalculate approved leave after a policy, holiday or calendar change.
  3. Where a correction is needed, use an explicitly authorized, audited adjustment (`leave:adjust`, or a reviewed batch) with a reason, the employee notified, and the change visible as its own ledger entry.
- **Interaction with current specs:** spec 48 (F-15) currently re-evaluates the day count of approved requests on `holiday.changed`, and spec 59 (F-16) posts an automatic `policy_adjustment` for entitlement changes (PRD §6.7 exception). **Those specs are unchanged.** If PR-2 is approved, spec 48's hook and spec 60's handling are edited before they start, and whether F-16 counts as an explicit adjustment is decided at the same time.
- **Status:** **proposed decision requiring business approval** (Aditya). Not applied to any spec.

### PR-3. Configurable legal warnings

- **Idea:** a company or its counsel attaches a warning to a policy value (e.g. "below the notice period in your contract template — confirm with counsel"), shown when HR publishes a version outside a range they set. Warnings inform; they never block, and they are not statutory rules supplied by the product.
- **Constraints:** the product ships no statutory thresholds and claims no automatic legal compliance. Jurisdiction-specific rules still go through counsel review (§6, spec 44 §4).
- **Status:** possible future enhancement. Not in Phase 2 scope.

### PR-4. Multiple employee groups

See §9a. Possible future extension; not approved.

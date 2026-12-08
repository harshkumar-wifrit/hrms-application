# Attendance Rules Policy, Employee Groups and the Day Evaluator

## Overview

"As an HR admin, I define a late-mark rule for one branch without a code change." This spec registers the attendance rules as versioned policy (spec 33), adds the employee groups that policy scope already allows but nothing provides, and builds the **day evaluator**: one pure function that turns a day's schedule, punches, leave and rules into a status with a plain-language explanation. The live punch card (51), nightly processing (53) and the registers all call the same function, so an employee never sees two answers for the same inputs.

**Implements:** ATT-002 `[Config]` (per employee group, branch or shift), ATT-006 (rules: breaks and net working hours), §6.6 business rules ("policies are effective-dated; recalculation uses the policy valid on each date"; status precedence "documented for admins"), §6.6 acceptance criterion 1 (evaluator part), AC-03 (attendance), OBJ-2, OBJ-5, §14 testing (fixed-input expected-output tests reviewed by a domain expert).
**Depends on:** 49, 33

## Requirements

### Employee groups (policy scope `group`)

- `EmployeeGroup { code, name, status }` and `EmployeeGroupMember { employeeId, groupId, effectiveFrom, effectiveTo }` — **at most one group per employee on a date** (exclusion constraint), used by every policy type that allows the `group` scope. Settings → Policies → Groups: list, members, bulk add by filter (`policy:configure`), audited.
- A helper `policyScopeFor(employeeId, date)` returns the employee's entity, branch and group on that date for `resolvePolicy`.

### Policy type `attendance_rules` (scopes none, entity, branch, group)

- `graceMinutes`; `halfDayIfLateBeyondMinutes` (optional); `earlyExitGraceMinutes`; `fullDayMinutes` and `halfDayMinutes` (net worked thresholds; below half-day the day is absent); `rounding` (none | nearest | floor | ceil, to N minutes, applied to worked minutes); `breakMode` none | fixed (deduct the shift's scheduled break) | tracked (break punches); `weeklyOffs` (days of the week plus optional "nth weekday of the month", e.g. 2nd and 4th Saturday); `singlePunchHandling` (a day with one punch is `missing_punch` and counted absent until regularized — the default — or half day); `geofence` off | flag (used by 52); `webPunch` on | off; `maxOfflineHours` (used by 51).
- Precedence of values: **shift override (49) > group > branch > entity > company**.
- Policy type `attendance_period` (scopes none, entity): `cycleStartDay` 1–28 and `lockAfterDays` (planned lock date = period end + N). Used by regularization caps (54), the lock (56) and reports.
- Defaults are placeholders pending the legal review in 44 §4 and say so in their description.

### Weekly offs in the schedule

- `scheduleFor` (49) gains `isWeeklyOff` from the rules in force for the employee on that date, unless a roster override says otherwise.

### Day evaluator (pure)

- `evaluateDay({ schedule, holiday, punches, leave, regularization, rules }) → { status, flags[], firstInAt, lastOutAt, workedMinutes, breakMinutes, netMinutes, lateMinutes, earlyExitMinutes, leaveFraction, lopFraction, payableFraction, explanation[] }`. No database access and no clock: the same input always gives the same output.
- `lateMinutes` counts from the shift start; a punch inside the grace is on time. Punches from different sources within 60 seconds count as one (§6.6 "two devices punching one employee within a minute are merged").
- **Precedence (fixed, shown to admins on the Policies screen as "How a day is decided"):** an HR correction (55) over everything; approved leave over absent; holiday and weekly off over working-day rules; then the punch rules. Work on a holiday or weekly off is shown as such with its minutes; **no overtime or compensatory off accrues** (ATT-009, LVE-011 are P2; §6.6 "overtime never accrues without an approved rule and approval").
- `explanation[]` names the rule, its version and scope, and the numbers: "Late by 12 min: in at 09:42; shift Morning 09:30 + 10 min grace (Attendance rules v3, Bengaluru branch)" (OBJ-5).
- **Case table** `evaluate-day.cases.ts` with expected outputs, reviewed by a domain expert before release (§17 domain verification): on time, late, late beyond the half-day limit, short hours (half day), below half-day (absent), early exit, missing out punch, no punches, weekly off, holiday, worked on a holiday, half-day leave with half present, full-day leave, night shift, flexible shift, tracked breaks, fixed break, rounding, merged duplicate punches.

## Notes

- The evaluator does not decide pay; `lopFraction` and `payableFraction` are inputs that spec 62 freezes at lock.
- Late-count deductions are not built (see 44 §2).

## Testing

1. **Given a shift starting 09:30 with 10 minutes' grace, when an employee punches at 09:42, then the day shows late with the rule and minutes late visible** — the evaluator returns `late`, `lateMinutes` 12 and the explanation line naming the rule (the employee-facing display is checked in 51 and 55)
2. AC-03: v2 (grace 5) effective 1 Nov → 31 Oct evaluates with v1 (grace 10), 1 Nov with v2
3. Precedence: a group rule beats the branch rule; a shift override beats the group rule
4. Weekly offs "Sunday + 2nd and 4th Saturday": in November 2026, 14 and 28 Nov are off, 7 and 21 Nov are working days
5. Every case in the case table passes; a case without an expected output fails the suite
6. Two group memberships for one employee on one date → refused by the database
7. The evaluator module imports neither Prisma nor a clock (unit check)
8. Non-`policy:configure` user → 403 on groups; another tenant's group id → 404
9. `npm run test`, `test:integration`, `lint`, `build` pass

## Local implementation and acceptance status (2026-12-08)

**Local implementation: complete and verified. Formal acceptance: pending.** The implementation uses `EmployeeGroupMembership` as the schema/model name and preserves the existing versioned policy and shift/roster systems.

| Area | Local result |
|---|---|
| Employee groups | Create, rename, deactivate/reactivate, individual and filtered bulk assignment, transfer, end membership, current roster, historical membership and audit history. A GiST exclusion constraint prevents overlapping group memberships for an employee. Management routes require `policy:configure`. |
| Attendance policies | Registered `attendance_rules` and `attendance_period` with the existing Spec 33 policy engine, effective dates, scope precedence, validation, previews, audit history, end-version action and copy-as-new-version rollback workflow. Missing required attendance rules raise `POLICY_NOT_CONFIGURED`; published versions are not edited in place. |
| Periods and defaults | Period boundaries/lock dates preview from the configured cycle. New tenants receive two editable drafts; existing tenant policies are not overwritten and no starter draft is auto-published. |
| Day evaluator | Pure `evaluateDay` module with fixed expected cases, stable punch dedupe, fixed/tracked breaks, paid/unpaid deductions, rounding, overnight/flexible shifts, leave, correction, holiday/off precedence, fractions, flags and detailed explanations. It imports neither Prisma nor a system clock. |
| Security and database | Migration `20261210100000_attendance_rules_groups` adds tenant-safe group and membership tables, forced RLS/grants, checks and overlap exclusion. It was applied only to the guarded local `hrms_dev` database after a verified pre-migration backup. Full tenant/RLS and route-isolation tests pass. |
| Frontend | Settings → Policies includes attendance rules, attendance period, employee groups, version copy/deactivation and “How Attendance Is Calculated”. Group filters use existing search, department, branch and designation data. |
| Verification | `npm test`: API 1,827 passed; web 262 passed. `npm run test:integration`: 60 files, 2,344 passed, 33 todo, 0 failed. `npm run lint`, `npm run build`, `prisma validate`, and local `prisma migrate status` pass. Details: `context/spec-50-progress.md`. |

### Acceptance still pending

- A domain expert must review the fixed evaluator outcomes, explanation language, decision precedence, fractions and flexible-arrival/grace interaction. The pasted source policy documents remain reference material; the sample configuration is optional and editable.
- Legal/compliance review of the provisional defaults and weekly-off behavior is pending. This implementation does not certify statutory compliance.
- Signed-in browser walkthrough of the Settings workflows is pending. The local browser showed the sign-in page; computer-use instructions in this session prohibited automating authentication. See the progress report for exact scope.
- `Employee` has no employment-type property; management filters use the existing department, branch and designation fields. No employment-type data was invented.
- Punch entry, nightly processing, regularization/registers, actual attendance locking and payroll integrations remain in their later specifications. Overtime, salary deductions, leave accrual, penalties and the other deferred features above remain out of scope.
- Owner acceptance, review and any commit/push/merge remain pending.

# Loss of Pay and Locked-Period Inputs for Payroll

## Overview

"Leave without pay generated automatically from absences or insufficient balance, sent to payroll." Phase 3 builds payroll, but Phase 2 must already hand it trustworthy inputs: at lock, each employee's payable and loss-of-pay days for the period are frozen in a snapshot that never changes afterwards (later changes become spec 56's queued adjustments). Until Phase 3, the pilot's existing payroll tool reads the same figures from an export — the bridge that lets the pilot run a month without the attendance spreadsheet.

**Implements:** LVE-009, AC-10 (snapshot side), §6.6 main workflow ("month closes, lock, payroll reads"), §8 W-6 step 1 ("lock inputs — attendance, leave"), §18 Phase 2 completion criterion, §14 consistency ("payroll lock is atomic" — applied to the input snapshot).
**Depends on:** 56, 60, 53

## Requirements

### Loss of pay per day

- From the evaluator (50): an absent working day with no approved leave, holiday, weekly off or approved regularization → LOP 1; a half-day absence → 0.5; unpaid leave (including excess converted with the employee's consent, 60) → its fraction.
- Shown on the employee's day and period summary with the reason ("Absent — no leave or regularization").
- **No LOP from a flag alone** (late, out of fence, offline): only from a day's status (PRD principle 2). Late-count deductions are not built (44 §2).

### Before the lock

- The pre-lock checklist (56) lists employees with LOP days in the period. Employees see an ESS banner: "2 days will be loss of pay unless regularized or covered by leave by <planned lock date>". (No notification type exists for this in §16; the banner is the signal.)

### Snapshot at lock

- In the lock transaction: `TimeInputSnapshot { periodId, legalEntityId, employeeId, version, workingDays, presentDays, payableDays, lopDays, lopDates[], paidLeaveByType, unpaidLeaveDays, holidays, weeklyOffs, generatedAt }` per employee. **Immutable** (no UPDATE/DELETE grant and a trigger). A re-lock after a reopen (56) writes `version + 1`; earlier versions stay.
- It is what Phase 3's draft payroll run (PAY-004) reads, together with queued `PostLockAdjustment`s.
- Large tenants: if generation would exceed the request budget, the lock runs as one job that writes the lock and all snapshot rows in one transaction or none.

### Export for the pilot's payroll

- `GET /api/attendance/periods/:id/inputs.csv` (`attendance:read-locked` or `attendance:lock`): one row per employee with the snapshot's figures and pending adjustments; filename with tenant, entity and period; logged as an export (`attendance.inputs.export`: who, period, row count).

## Notes

- Payable-day arithmetic for pay (proration method, D-4) is Phase 3; Phase 2 freezes days, not money.
- Module: `attendance`.

## Testing

1. Absent without leave → LOP 1; regularized → 0; half-day absence → 0.5; 0.5 day of excess converted to unpaid → 0.5 unpaid
2. Lock October → one snapshot row per active employee; totals equal the sum of the day fractions; UPDATE on a snapshot row → refused by the database
3. **Given a locked period, when an attendance or leave change affects it, then locked amounts do not change and an adjustment is queued for the next period** (AC-10 — snapshot unchanged, adjustment present)
4. Reopen and re-lock → version 2 written, version 1 kept
5. CSV: HR and Payroll Admin get it, a manager gets 403; an audit row with the row count
6. Snapshot generation for 500 employees completes within the lock (or its job) all-or-nothing; time recorded for 76
7. `npm run test`, `test:integration`, `lint`, `build` pass

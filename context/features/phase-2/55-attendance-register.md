# Attendance Register, My Attendance and HR Corrections

## Overview

The screens where attendance is read and, by HR only, corrected. Employees see every day's status with the rule that produced it and can act on it (PRD principle 3: "employees see the data used about them and can dispute it"); managers see their team; HR sees its scope, reviews exceptions and corrects a day with a reason that is audited in the same transaction. Raw punches are visible and never editable. Supersedes paused spec 19.

**Implements:** ATT-007 (exceptions surfaced), §6.6 permissions ("employee sees own records; manager sees team within reporting chain; HR sees scope-limited"), §6.6 acceptance criterion 1 (shown to the employee), AC-01 and AC-02 for attendance, OBJ-5, §2 principle 3, §10 screen inventory ("my attendance"), UF-O (dispute path), guardrail "corrections write to `AttendanceDay` with a required reason, and every such mutation writes `AuditLog` in the same transaction".
**Depends on:** 53, 54, 52

## Requirements

### My attendance (`/ess/attendance`, `attendance:read` self)

- A month calendar (a list of day cards on a phone): status in the one status vocabulary with its icon, in and out times, net hours, flags. Tapping a day shows the **explanation lines** (rule, version, scope, numbers), the raw punches (with own location when captured), any regularization and its status, and the actions **Regularize** (54) and **Report an error** (spec 40's correction path, for anything regularization does not cover).
- Period summary: present, late, half day, absent, on leave, holidays, weekly offs, payable days (loss of pay shown once 62 exists).

### Register (`/attendance`)

- HR (`attendance:read` at its scope) and managers (team): employees × days, or one day's list, with filters (date range, entity, branch, department, status, flag). A **raw punches drawer** reads `PunchLog` read-only; coordinates only with `attendance:read-location` (52).
- **Exceptions** tab: day flags (missing punch, late, early exit, short hours, absent without leave) and unreviewed punch flags (52), each with its owner (employee, manager or HR) and next action (regularize, review, correct).
- `attendance:read` is added to `SELF_SERVICE` (self) so every role can see its own days, not only the Employee template.

### HR correction

- `attendance:correct` (existing grants: super_admin, organization_admin, hr_admin all; hr_executive department): set a day's status, and optionally in and out times, with a **required reason** → the day is **pinned** (`isCorrected`, by, at, reason), a revision row (`correction`) and an `attendance.correct` audit row with from/to, all in one transaction. A failed audit insert rolls the correction back.
- **Unpin** (return the day to the engine) needs a reason and is audited the same way.
- A day inside a locked period → refused naming the period and pointing to the HR override (56).
- Managers cannot correct (prototype rule; PRD §7 gives Manager "V A", not "E").

## Notes

- Payroll Admin's locked-only view arrives with its permission in 56.
- Module: `attendance`.

## Testing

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

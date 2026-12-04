# Attendance Lock, HR Override and Post-Lock Adjustments

## Overview

The Phase 2 gate is "the pilot customer runs a full month without spreadsheets **and the attendance lock works**". After HR locks an attendance period, its days cannot change without a logged HR override, and a change that is overridden does not rewrite the locked figures — it becomes an adjustment queued for the next period (AC-10). Managers with open items are reminded before the lock. Payroll Admin reads locked data only, as PRD §7 says. Spec 33 built `PeriodLock` and `isDateLocked`; this is their first writer.

**Implements:** ATT-014, NT-09, AC-10 (attendance side), §6.6 acceptance criterion 2 (with real locks), §6.6 permissions ("Payroll Admin reads locked data; only HR can override a lock"), PLT-007 (a closed period never changes), PRD §7 matrix (Payroll Admin "V (locked data only)" on attendance and leave), §18 Phase 2 completion criterion.
**Depends on:** 55, 54, 50, 33

## Requirements

### Periods

- An attendance period per legal entity comes from `attendance_period` (50): cycle start day and planned lock date (period end + `lockAfterDays`). Phase 3's pay periods (PAY-003) become the source later; lock rows stay the same (`PeriodLock` kind `attendance`).

### Pre-lock checklist (`/attendance/lock`, `attendance:lock`)

- Per entity and period: days not yet processed (**blocking** — process first), pending regularizations, pending leave touching the period, unreviewed punch flags, absences without leave (future loss of pay, 62), pinned days. Each item names its owner. Non-blocking items are acknowledged by HR when locking.

### Lock

- HR locks a period for an entity → a `PeriodLock` row (who, when) and an audit row in one transaction; spec 62 adds its snapshot of the period's figures to that same transaction.
- From then on, for those dates: processing skips them; regularization submit and approval, leave apply, approval and cancellation, holiday, shift, roster and rules changes, and HR correction are **refused, naming the period and pointing to the HR override**.
- **NT-09** (IN, EM; priority `normal`): three days and one day before the planned lock date, to managers with open items for that period in their team (pending approvals, unreviewed flags), once each. (§6.6 also mentions "three days before month-end"; the §16 catalogue's lock-relative timing is used.)

### HR override (only HR)

- An `attendance:lock` holder overrides specific employee-days with a **required reason**: the change is applied (correction, regularization, leave), with a revision (`override`), an audit row and a **`PostLockAdjustment { periodId, employeeId, date, from, to, payableDelta, lopDelta, reason, sourceType, sourceId, status queued }`**. The locked snapshot (62) is never changed; Phase 3's draft run (PAY-004) consumes queued adjustments in the next period (AC-10).
- **Reopen** a whole period (rare): `reopenedAt` and `reopenReason` on the lock (spec 33), audited. In Phase 3 reopening will also need payroll not to be locked for that period; in Phase 2 it is always allowed. Re-locking writes a new snapshot version; the old one is kept.

### Payroll Admin

- New permission `attendance:read-locked` — payroll_admin (all) — reads days, snapshots, adjustments and leave in **locked periods only**. The migration removes payroll_admin's `attendance:read` from system roles whose grant still equals the template's (a tenant's own edit is left alone and reported); logged in `decisions-made.md`.

### Permissions

- `attendance:lock` — hr_admin (all). Organization Admin ("V E") and Super Admin ("V") do not get it: "only HR can override a lock".

## Notes

- Module: `attendance`. Lock and override screens are desktop-first but usable at 390 px.

## Testing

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

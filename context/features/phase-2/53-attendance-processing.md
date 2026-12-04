# Attendance Day Processing and Missing-Punch Notices

## Overview

The daily job that turns schedules, punches, holidays, leave and regularizations into the final `AttendanceDay` — the record payroll will trust. It is idempotent, recomputes with the policy valid on each date, shows what changed when it recomputes, never touches a locked day or overrides an HR correction, and tells employees the next morning which days need their attention. Supersedes paused spec 18.

**Implements:** ATT-007, AU-01, ATT-006 (net working hours), NT-07, W-2 step 1, §6.6 business rules (effective-dated recalculation; status precedence), §6.6 exceptions (two devices within a minute merged; a shift crossing midnight), §17 high-risk area 5, §11 "one attendance day per employee per date".
**Depends on:** 50, 51, 48, 29, 30

## Requirements

### `AttendanceDay` v2

- Migration adds `netMinutes`, `breakMinutes`, `lateMinutes`, `earlyExitMinutes`, `flags[]`, `leaveFraction`, `lopFraction`, `payableFraction`, `policyVersionId`, `shiftVersionId`, `explanation` (JSON), `computedAt`, `inputsHash`; keeps the correction columns (`isCorrected` …, used by 55). Unique per tenant, employee and date (exists).
- `AttendanceDayRevision` (append-only): day, from → to (status and key numbers), reason `nightly | reprocess | regularization | leave | correction | policy_change | roster_change | holiday_change | mapping | override`, actor or job, time. This is AU-01's "recomputation shows what changed".

### Processor

- `processDays(tenantId, dateRange, employeeIds?)`, per employee and date: `scheduleFor` (49/50) → holiday (48) → the employee's punches in the shift's window (shift start − 4 h … shift end + 6 h, in the branch's zone; a crossing shift belongs to its start date) → approved regularization (54) and approved leave (60) through their module services → `evaluateDay` (50) → upsert. A row is written only when `inputsHash` changes; a changed outcome writes a revision.
- Dates inside a **locked period** (56) are never recomputed. A **pinned** day (HR correction, 55) keeps its outcome; the revision records what the engine would have said.
- No rows before the joining date or after the exit date.
- Until 54 and 60 exist their hooks return nothing — documented extension points.

### Triggers

- **Nightly** per tenant (a `JobSchedule` row, 02:00 tenant time): yesterday and the day before (late device batches).
- **On demand:** `POST /api/attendance/process { from, to, employeeIds? }` (`attendance:correct`, scope-checked, at most 62 days) → a job; its result lists the changed days.
- **Event hooks** enqueue recomputation of the affected employee-dates: a punch for an already-processed day, `holiday.changed`, `roster.changed`, an attendance-rules version published with a past effective date on open dates, a regularization approved, a leave approved or cancelled, a device mapping added (74).

### NT-07 and W-2 step 1

- Next morning at a tenant-set time (`missingPunchNoticeAt`, default 10:00): every employee whose day yesterday has `missing_punch`, `short_hours` or is absent without leave gets **one in-app notice** with a link to regularize (§16: channels IN and MSG; MSG is NTF-004, P2, not built). Once per employee per date (idempotency key). Priority `normal`.

### Today

- Today is not final until processed; the live views (51, 69) evaluate on the fly with the same evaluator.

## Notes

- Payroll reads days only through spec 62's lock snapshot, never this table directly.
- Module: `attendance`.

## Testing

1. Run the processor twice over a week → identical rows and no revision from the second run
2. AC-03: a v2 rule effective 1 Nov published on 3 Nov; reprocess 30 Oct–2 Nov → October days unchanged, November days revised with reason `policy_change`
3. A device punch at 09:01:10 and a web punch at 09:01:40 → one in-punch in the evaluation, both raw rows kept
4. Night shift 22:00–06:00 → hours attributed to the start date
5. A locked date is skipped; a pinned day keeps its status and the revision shows the engine's view
6. No punches on a working day → absent; NT-07 once the next morning; rerunning → no second notice
7. Worked on a holiday → status holiday with minutes, nothing accrued
8. Processing tenant A changes no row of tenant B; on-demand for an employee outside scope → 404
9. 500 employees × 1 day processed within a time recorded for spec 76
10. `npm run test`, `test:integration`, `lint`, `build` pass

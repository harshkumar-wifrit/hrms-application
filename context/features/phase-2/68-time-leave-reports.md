# Attendance and Leave Reports, Scheduled Delivery

## Overview

The three P1 time-and-leave reports from §15 — attendance summary, absenteeism and leave utilization — on spec 67's framework, and scheduled delivery: reports sent on a schedule as secure links that require sign-in, never as attachments, skipping anyone who has lost access.

**Implements:** RPT-A2, RPT-A3, RPT-L1, RPT-001 (scheduled delivery), AU-13, §15 delivery rule 1 ("scheduled reports are sent as secure links that require sign-in, not as attachments"), §15 standing definition ("working days: from the employee's shift and holiday calendar, not a fixed 30"), AC-03 (reports use each date's policy).
**Depends on:** 67, 53, 56, 58, 60

## Requirements

### Reports

- **RPT-A2 Attendance summary:** per employee and period, present, absent, late, half-day and on-leave days, from `AttendanceDay` as computed with the policy version valid on each date. Access: HR, Manager (team), Payroll (locked months only — `attendance:read-locked`). Live.
- **RPT-A3 Absenteeism:** unapproved absent days ÷ scheduled working days (from each employee's schedule and holidays), by team, department and period. Access: HR, Department Head. Daily (materialized, `refreshedAt` shown).
- **RPT-L1 Leave utilization:** days taken ÷ days credited per leave type; balances and expiring balances, from the ledger. Access: HR, Manager (team). Daily.

### Scheduled delivery (AU-13)

- Any report with a saved view can be scheduled: daily, weekly or monthly at a tenant-time hour, to the scheduler themself (needs only `report:view`) or to named users or roles (`report:schedule`).
- The job sends each recipient an in-app notice and an email containing **a link that requires sign-in** — no data, no attachment. The report runs under **the recipient's own scope** when opened. A recipient who no longer has access is **skipped**, and the skip is logged.
- Notification type `report.scheduled` (category `general`, priority `low`) cites AU-13 as its catalogue source, since §16 lists the automation but no NT row — *confirm with Aditya*.

### Permissions (templates + back-fill)

- `report:schedule` — super_admin, organization_admin, hr_admin (all).

## Notes

- Module: `reports`.

## Testing

1. RPT-A2 across a mid-month rules change uses each date's version (AC-03)
2. RPT-A3 working days come from the employee's calendar: one employee working Saturdays and one not have different denominators for the same month
3. RPT-L1 totals equal the ledger's sums
4. Payroll Admin: RPT-A2 for an open month → no rows; for a locked month → rows
5. A weekly schedule sends one link per recipient; the email has no report data; a recipient who lost `report:view` is skipped and logged; the link requires sign-in
6. Materialized reports show `refreshedAt` and refresh daily
7. All five states; 360 px cards
8. `npm run test`, `test:integration`, `lint`, `build` pass

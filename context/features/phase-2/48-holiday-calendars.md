# Holiday Calendars per Location

## Overview

Attendance needs to know which days are holidays before it can call anyone absent, leave needs them to count days, and spec 38 left the SLA clock on calendar hours "until holidays exist". This spec adds holiday calendars per location with optional holidays (§13: holiday lists must be configurable per branch because state shops and establishments rules differ), and a service the other modules ask instead of reading the tables.

**Implements:** LVE-007, §13 "State shops and establishments rules … holiday lists must be configurable per branch **[Config]**", §6.6 business rule (holiday precedence — input), spec 38 note (working-calendar input), §14 maintainability (modules talk through services).
**Depends on:** 24, 33, 35, 44

## Requirements

### Calendars

- `HolidayCalendar { name, year, optionalAllowance, status draft | published }` with `Holiday { date, name, kind mandatory | optional, note }`. A calendar is assigned to branches (`HolidayCalendarBranch`); one calendar per year can be the **company default** for branches with none.
- An employee's holidays come from their branch's calendar **on that date** (spec 35's as-of placement), so a transfer mid-year switches calendars on the transfer date.
- **Optional holidays:** an employee picks up to `optionalAllowance` of the calendar's optional days on `/ess/leave` → Holidays, any time before the date, and may cancel a pick before the date. No approval by default — it is an entitlement (*check against the pilot's policy in 44*). A picked optional day is a holiday for that employee only.
- **Floating holidays** (a quota placed on a day of the employee's choosing) are delivered as leave category `floating_holiday` in specs 57 and 60: they consume an allowance and need a ledger.

### Screens

- `/attendance/settings` → **Holidays** tab (`holiday:manage`): calendars by year, create, **copy from last year** (dates editable), **CSV import** (date, name, kind) with spec 41's preview, row errors and confirm, branch assignment, publish.
- Every employee sees their own calendar for the year and the next holidays on ESS.

### Changes and locks

- Adding, moving or removing a holiday dated inside a **locked attendance period** is refused, naming the period (PLT-007; `isDateLocked`; locks are written by spec 56).
- A change on an open date publishes a `holiday.changed` hook: attendance processing (53) recomputes the affected employee-dates and leave (60) re-evaluates the day count of pending and approved requests. Until those specs exist the hook has no listeners — a documented extension point.
- Every create, change, publish and assignment is audited (`holiday.*`).

### Service

- `holidayFor(employeeId, date)` → `{ kind: holiday | optional_picked | none, name }` and `holidaysBetween(employeeId, from, to)`, exported by the holidays module. Attendance, leave and approvals call these; they never query the tables.

### Permissions (templates + back-fill)

- `holiday:manage` (configuration, "G (HR policies)" in PRD §7) — super_admin, hr_admin (all). Reading one's own calendar needs no extra permission.

## Notes

- Module: `attendance` ("Attendance & Leave", as the prototype and spec 10 have it). Whether leave gets its own module code is a packaging question (Q-3) — *confirm with Aditya*.
- Weekly offs are not holidays; they come from the attendance rules (spec 50).

## Testing

1. Bengaluru and Pune branches with different calendars: an employee transferred to Pune effective 15 Aug gets Bengaluru's holidays before and Pune's from that date
2. `optionalAllowance` 2: two picks succeed, the third is refused naming the allowance; cancelling one before its date frees a pick; a past pick cannot be cancelled
3. A holiday added on a date inside a lock (row inserted directly) → refused naming the period; on an open date → `holiday.changed` published (hook test)
4. Copy from last year; CSV import with a bad date and a duplicate → preview lists row, column and reason; nothing saved until confirm
5. A branch with no calendar uses the company default
6. Non-`holiday:manage` user → 403 on the tab and the API; another tenant's calendar id → 404; audit rows written
7. All five states, 390px, keyboard
8. `npm run test`, `test:integration`, `lint`, `build` pass

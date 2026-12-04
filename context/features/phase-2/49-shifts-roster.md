# Shift Master and Roster

## Overview

Every attendance decision starts with "what was this person scheduled to work that day". This spec replaces the placeholder `Shift` table (one hardcoded "General" shift) with a shift master that supports fixed, rotating and flexible shifts, effective-dated so a changed shift never rewrites history, and a roster that assigns employees to shifts in bulk. It also answers the two scheduling edge cases the PRD names: a shift crossing midnight, and branches in different time zones.

**Implements:** ATT-003, §6.6 exception "a shift crossing midnight attributes hours to the shift start date", §17 high-risk area 5 (shift crossing midnight; daylight or time-zone differences between branches), §11 `shift_roster`, §6.6 business rule "policies are effective-dated".
**Depends on:** 48, 33, 35

## Requirements

### Shift master

- `Shift { code, name, kind fixed | rotating | flexible, status }` (identity) and `ShiftVersion { effectiveFrom, effectiveTo, start "HH:MM", end "HH:MM", crossesMidnight (derived: end ≤ start), scheduledBreakMinutes, requiredMinutes (flexible), windowStart/windowEnd (flexible), coreStart? (flexible), overrides { graceMinutes?, halfDayMinutes?, fullDayMinutes? } }`.
- Versions follow spec 33's rules: a published version is never edited; changing a shift publishes a version from a date; the database refuses overlapping ranges (exclusion constraint). The rule overrides on a version are the "per shift" level of ATT-002 and win over the attendance rules policy (spec 50).
- **Rotating:** `RotationPattern { name, anchorDate, steps[{ shiftId | off, days }] }` repeating from the anchor date.
- **Flexible:** no fixed start; the day needs `requiredMinutes` inside the window; lateness only against `coreStart` if one is set.
- Migration: existing `Shift` rows become `Shift` + one `ShiftVersion` effective from the tenant's creation date; existing `AttendanceDay.shiftId` keeps pointing at the same shift.

### Roster

- `ShiftAssignment { employeeId, shiftId | rotationPatternId, effectiveFrom, effectiveTo }` — no overlap per employee (exclusion constraint). A **default shift per branch** (else per company) applies when an employee has no assignment.
- `RosterOverride { employeeId, date, shiftId | off, reason }` for a one-day change (a swap); it wins over the assignment.
- **Bulk assignment (ATT-003):** choose employees by filter (entity, branch, department, designation, group) or a CSV of employee codes → preview (count, names, current → new, overlaps) → confirm with an effective date. One audit row for the batch plus the assignment rows.
- Roster view `/attendance/roster`: employees × days (week or month) for HR and managers within scope; editable only with `roster:assign`; on a phone, one card per employee.

### Time zone per branch (§17 area 5)

- `Branch.timezone` (nullable → the tenant's). Shift times are wall-clock in the branch's zone and an attendance date is the branch's local date; instants stay UTC. Log this in `decisions-made.md` as a scoped extension of the "display in the tenant's time zone" rule: **attendance dates and shift times use the branch's zone; everything else still uses the tenant's**.

### Schedule service

- `scheduleFor(employeeId, date)` → `{ shiftVersion, startAt, endAt (UTC; a crossing shift ends the next day and belongs to the start date), zone, source override | assignment | default, holiday (from 48) }`. Weekly offs join it in spec 50. Other modules call this; none read the roster tables.
- A shift, assignment or override change dated inside a locked period is refused naming it (56); on open past dates it publishes `roster.changed` so attendance processing (53) recomputes — the prototype's "apply from date + optional reprocess".

### Permissions (templates + back-fill)

- `shift:manage` (configuration) — super_admin, hr_admin (all). `roster:assign` (PRD §7 "E" on attendance) — hr_admin, organization_admin (all); hr_executive (department).

## Notes

- Module: `attendance`. Screens: `/attendance/settings` → Shifts tab; `/attendance/roster`.

## Testing

1. Night shift 22:00–06:00 on 3 Nov, branch in Asia/Kolkata → starts 3 Nov 16:30Z, ends 4 Nov 00:30Z, belongs to 3 Nov
2. Branch in Asia/Dubai, tenant in Asia/Kolkata: a 09:00 shift starts 05:00Z and the date is Dubai's
3. Branch in Europe/London across the 29 Mar 2026 clock change: a 09:00 shift starts 09:00Z on 28 Mar and 08:00Z on 30 Mar (wall-clock time kept)
4. A version from 1 Dec moves the start 09:00 → 09:30: 30 Nov resolves to the old one, 1 Dec to the new; editing a published version is refused
5. Rotation A for 5 days / B for 5 days from an anchor resolves correctly on days 1, 5, 6 and 11
6. Bulk assign 40 Pune employees from 1 Dec: the preview lists 40 with overlaps flagged; confirm creates the assignments; an overlapping assignment is refused by the database
7. An override beats the assignment; no assignment → branch default → company default
8. HR Executive assigns only inside their department (outside → 404); a manager sees the roster read-only; another tenant's ids → 404
9. All five states; roster usable at 390px; keyboard
10. `npm run test`, `test:integration`, `lint`, `build` pass

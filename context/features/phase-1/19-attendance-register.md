# Attendance Register

## Overview

The screen HR actually lives in: the monthly attendance grid, per employee per day, with a read-only drawer showing the raw punches behind any cell. This is where the whole pipeline becomes visible.

**Depends on:** 18

## Requirements

### Page (`/(dashboard)/attendance`)

Reference: `ui-prototype/attendance.html`

- Month/date-range picker, defaulting to the current month
- Rows = employees, columns = dates, cells = status
- Filters: department, designation, status, employee search
- Summary counts across the top: present, late, half day, absent, leave
- Page note: times are shown in the tenant's timezone, and device punches appear within ~10 minutes of upload

### Status colours

From the spec-03 helper, never chosen per screen: present → `success` · late / half day → `warning` · absent → `destructive` · leave → `info`.

### Day detail drawer

Clicking a cell opens a Sheet:

- `firstInAt`, `lastOutAt`, worked hours, status, shift applied
- **Raw punches list — strictly read-only.** Every punch with its time, device and verify mode. No edit control exists anywhere in this list.
- Correction history if the day was corrected: who, when, reason, diff
- Days flagged by spec 18 (odd punch count) show their warning here

### Times

Rendered in the tenant's timezone. A shift crossing midnight shows a `+1` marker on the out time.

### Role behaviour

| Role | Sees | Can correct |
|---|---|---|
| `tenant_admin`, `hr` | All employees | — *(corrections deferred)* |
| `manager` | Team only | No |
| `employee` | — | No access *(ESS deferred)* |

### Corrections are deferred

The correction flow (edit `AttendanceDay` with a mandatory reason + audit) is **not** in Increment 1. Where the button will go, render it disabled with a "Coming soon" tooltip. Do not build a half-working edit path.

## Notes

### Raw punches are read-only, permanently

Not "read-only for now" — this is the product's evidentiary guarantee. If a punch looks wrong, the fix is a correction on `AttendanceDay` with a reason, never an edit to the punch. (Guardrail 9.)

### Performance

A 300-employee month is 9,000 cells. Query the range in one go rather than per employee, and paginate employees. Verify with a realistically sized seed, not five rows.

### Empty months

A tenant that just onboarded has no data. That is an empty state with guidance ("map device users to start seeing attendance"), not a blank grid.

## Testing

1. Seed a realistic month via the simulator, then open the register → grid renders with correct statuses
2. Summary counts match the grid
3. Filters narrow correctly; combined filters work
4. Click a `late` cell → drawer shows correct in/out, worked hours and the raw punches behind it
5. Confirm there is **no** way to edit a raw punch — inspect the drawer and try the API directly
6. A day flagged for an odd punch count shows its warning
7. Times render in tenant timezone; change the tenant timezone → all times shift correctly
8. As `manager` → only their reports appear, no correction affordance
9. Correction button is visibly disabled with a tooltip
10. A tenant with no attendance → guidance empty state
11. Load a 300-employee month → acceptable response time, and verify it isn't issuing one query per employee
12. Disable `attendance` → module-locked state
13. `npm run build` passes

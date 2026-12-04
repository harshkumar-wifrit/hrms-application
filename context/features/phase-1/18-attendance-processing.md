# Attendance Processing — Punches to Attendance Days

## Overview

The engine that turns raw punches into the final attendance record: group a day's punches per employee, apply the shift rules, and write one `AttendanceDay` row. This is where the product's actual value is produced.

**Depends on:** 17

## Requirements

### The processor

Input: a tenant, a date range, and optionally specific employees.
Output: `AttendanceDay` rows, created or updated.

Steps per employee per date:

1. Collect that employee's `PunchLog` rows for the date, via `DeviceUserMap`
2. Sort by time; first punch → `firstInAt`, last punch → `lastOutAt`
3. Compute `workedMinutes`
4. Apply the shift rules to derive `status`
5. Upsert on `@@unique([tenantId, employeeId, date])` — **never** insert a duplicate

### Status rules (default "General" shift)

| Condition | Status |
|---|---|
| No punches, and it's a working day | `absent` |
| First in within `startTime + graceMinutes` | `present` |
| First in after grace | `late` |
| `workedMinutes` below `halfDayMinutes` | `half_day` |
| Date is a weekly off | `weekly_off` |

`half_day` takes precedence over `late` when both apply. Weekly off is Sunday by default in Increment 1.

### Idempotency

Running the processor twice over the same range produces the same result and no duplicate rows. This is non-negotiable — it will run repeatedly, on a schedule and on demand.

Corrected rows (`isCorrected = true`) are **never** overwritten by reprocessing. A human decision outranks the engine.

### Triggers

- **Scheduled:** a job that processes the current and previous day, so late-arriving device batches get picked up
- **On demand:** an authenticated endpoint to reprocess a date range, for use after a mapping fix (spec 17)

### Odd punch counts

An odd number of punches (forgot to punch out) must not crash or silently produce nonsense. Record what is known, leave `lastOutAt` null, and mark the day so the register can flag it for correction.

## Notes

### Why this is separate from ingestion

Ingestion (spec 16) must be fast and never fail — a device retrying is worse than a late calculation. Processing is a separate, re-runnable step. This separation is also what makes reprocessing after a mapping fix possible at all.

### Shifts are configurable later

Increment 1 uses the single seeded "General" shift for everyone. The `Shift` table already exists with grace and half-day fields, so per-employee shift assignment is a later spec, not a rewrite.

### Timezone

Grouping punches "by date" means **the tenant's date**, not UTC's. A punch at 00:30 IST belongs to that IST day. Get this wrong and every night-shift employee's attendance is wrong.

## Testing

Use the simulator to create the scenarios.

1. Normal day — in at 09:05, out at 18:10 → `present`, correct `workedMinutes`
2. Late — in at 10:30 (grace 15 min from 09:00) → `late`
3. Half day — in at 09:00, out at 11:00 → `half_day`
4. Both late and short → `half_day` (precedence rule)
5. No punches on a working day → `absent`
6. Sunday → `weekly_off`, regardless of punches
7. **Run the processor twice** → identical output, no duplicate rows
8. Manually set a row `isCorrected = true`, change its status, reprocess → **the correction survives**
9. Odd punch count → row created, `lastOutAt` null, flagged, no crash
10. A punch at 00:30 IST lands on the correct IST date, not the previous UTC date
11. Map a previously unmapped `deviceUserId`, then reprocess that range → their attendance appears
12. Process for Tenant A → no Tenant B rows touched
13. `npm run test` passes, `npm run build` passes

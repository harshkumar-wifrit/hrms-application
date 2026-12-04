# Devices & Mapping — Link Device Users to Employees

## Overview

The tenant-side screen where HR connects a device's internal user IDs to real employees. Until a `deviceUserId` is mapped, its punches sit in `PunchLog` doing nothing. This is the step that turns raw punches into someone's attendance.

**Depends on:** 16, 12

## Requirements

### Page (`/(dashboard)/attendance/devices`)

Reference: `ui-prototype/attendance-devices.html`. Four tabs.

### Tab 1 — Devices

- Devices assigned to **this tenant**, read-only: serial, label, last seen, health
- Health badge from `lastSeenAt`, same thresholds as spec 15
- Clear note that devices are registered by the platform team — tenants cannot add serials

### Tab 2 — Unmapped users

The important tab. Lists every `deviceUserId` that has punches but no `DeviceUserMap` row.

- Columns: device user ID, device, punch count, first seen, last seen
- "Map to employee" action → searchable employee select → creates the mapping
- Sorted by punch count descending, so the busiest unmapped IDs get fixed first
- Badge with the unmapped count in the sidebar nav item

### Tab 3 — Mapping

- Existing mappings: device user ID, device, employee, created date
- Edit (remap to a different employee) and remove
- One `deviceUserId` maps to exactly one employee per device (`@@unique([deviceId, deviceUserId])`)

### Tab 4 — CSV fallback

For devices that cannot push, or to backfill after an outage.

- Upload CSV of punches, preview parsed rows before committing
- Rows land in `PunchLog` exactly like pushed punches, deduped the same way
- One audit entry per upload batch

### Backfill on mapping

When a mapping is created, existing unmapped punches for that `deviceUserId` become processable. Either trigger reprocessing (spec 18) for the affected dates, or clearly record that they are pending — do not silently leave them stranded.

### Access

Module `attendance`; roles `tenant_admin`, `hr`. Audited: `device_map.create`, `device_map.update`, `device_map.delete`, `punch.csv_import`.

## Notes

### This is the step people forget

A new joiner is enrolled on the machine but never mapped here, and their attendance silently doesn't exist. That is why unmapped users get their own tab and a nav badge rather than being buried in a settings screen.

### Remapping does not rewrite history

Changing a mapping affects how punches are processed **going forward** and on explicit reprocess. Existing `AttendanceDay` rows are not silently rewritten — a correction is a deliberate, audited act.

## Testing

1. Use the simulator to push punches for an unmapped `deviceUserId`
2. Open the Unmapped users tab → the ID appears with the correct punch count and dates
3. Sidebar nav shows the unmapped-count badge
4. Map it to an employee → it leaves Unmapped, appears in Mapping, audit row written
5. Its punches are now attributable — verify via spec 18's processing
6. Try mapping the same `deviceUserId` on the same device to a second employee → rejected
7. The same `deviceUserId` on a *different* device can map to a different employee → allowed
8. Remove a mapping → its ID returns to Unmapped
9. Upload a CSV → preview shows parsed rows; commit → `PunchLog` rows created, one audit entry
10. Upload the same CSV again → no duplicates
11. Devices tab is read-only — no way to add a serial, and a direct API attempt is rejected
12. As `manager` → 403; with `attendance` disabled → module-locked state
13. `npm run build` passes

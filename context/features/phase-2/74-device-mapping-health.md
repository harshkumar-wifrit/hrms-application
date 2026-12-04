# Device User Mapping and Device Health (Optional)

## Overview

Device punches carry the device's own user number, not our employee. HR maps each device user to an employee; punches that arrived before the mapping are processed once it exists. Devices that stop reporting are flagged and the admin is told, while everything else — web punching included — carries on (AC-06). Built with 73, only if the pilot uses devices. Supersedes paused spec 17.

**Implements:** ATT-011 (mapping, duplicate suppression), §12 ("devices offline flagged"; failure handling: attempts, last error, next retry, dead-letter with replay), NT-24 (integration failure to the admin), AC-06, §6.6 exception ("two devices punching one employee within a minute are merged", end to end).
**Depends on:** 73

## Requirements

### Mapping

- `DeviceUserMap` (exists) gains `effectiveFrom` / `effectiveTo`: HR (`device:map-users`) maps a device user to an employee from a date; re-mapping ends the previous row; nothing is deleted. Where the pilot's devices share one user-number space (Q-1), a tenant-wide mapping by employee code is offered instead of per-device rows.
- **Unmapped users** tab: device user numbers with punches but no mapping, with punch count and first/last seen.
- Saving a mapping enqueues processing of that employee's open dates since the mapping's start (53). Every map and re-map is audited.

### Device health

- Each device is **online** or **offline** from `lastSeenAt` against an expected interval (tenant setting). Offline past the threshold → shown as "offline since …" and **NT-24** (IN, EM) to `device:map-users` holders **once per outage**; recovery clears it.
- Gateway pull failures (73) use spec 29's attempts, last error and next retry, then the dead-letter list with replay, and raise NT-24.
- A device outage blocks nothing else: web punches, approvals and every core HR action keep working; the device's dates show "awaiting device data" until punches arrive (AC-06).

### Duplicates end to end

- The same employee on two devices within a minute → one punch in the evaluated day (50/53); both raw rows stay visible in the punches drawer (55).

## Notes

- Module: `attendance`. Screen: `/attendance/devices` (prototype `attendance-devices.html`: Devices · Unmapped users · Mapping · Import).

## Testing

1. An unmapped device user with punches is listed; mapping them processes their open days, which then appear in the register
2. A device silent for twice its interval → offline and NT-24 once; it reconnects → online; no second NT-24 for the same outage
3. **Given an integration outage, when core HR actions are performed, then they succeed and the dependent step shows as pending with a retry** (AC-06: gateway down — web punch, leave and approval succeed; the device's days show awaiting data; the pull retries)
4. Two devices within a minute → one punch in the evaluation, two raw rows in the drawer
5. Another tenant's device or mapping id → 404; audit rows on map and re-map
6. All five states, 390px, keyboard
7. `npm run test`, `test:integration`, `lint`, `build` pass

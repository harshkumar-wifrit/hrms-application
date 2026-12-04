# Biometric Punch Connector (Optional)

## Overview

§18's Phase 2 deliverables end with "**optional** biometric import". Devices vary by maker and firmware (R-07), so punches arrive through an adapter: file import first (always available), then a device push receiver or a gateway pull for the devices the pilot actually owns (Q-1). Every path writes the same append-only punches, deduplicated by the device's own log id. Build this only if spec 44 records that the pilot uses devices. Supersedes paused spec 16; spec 15's device registry stays as built.

**Implements:** ATT-011 (P2; listed in §18 Phase 2), §12 integration catalogue row "Biometric attendance devices" (device or gateway credentials, IP allowlist; scheduled pull every few minutes or device push; idempotent import by device log ID; devices offline flagged), R-07 mitigation, Q-1, §17 high-risk area 5 (duplicate device punches).
**Depends on:** 53, 15, 29, 41, 44 (Q-1)

## Requirements

### Adapter

- `PunchConnector` (`lib/attendance/connectors/`): turns its input into normalized punches `{ deviceSerial, deviceUserId, localTime, deviceLogId?, direction?, raw }`. Implementations, in this order, as Q-1 decides:
  1. **File import** — the export from the device vendor's software (CSV/XLSX, column mapping saved per device model). Always built.
  2. **Push receiver** `/iclock/*` (ADMS) — only if the pilot's devices push. Spec 16's rule stands: **capture a real payload from the actual device before writing the parser.**
  3. **Gateway pull** — a scheduled job every few minutes, if the devices sit behind a vendor gateway; credentials in the secrets store, never shown after entry (§12).
- All paths write `PunchLog { source device | import, deviceId, deviceUserId, punchedAt (device local time read in the device's branch zone, stored UTC), rawPayload }`, unique on `(deviceId, deviceLogId)` or, without a log id, `(deviceId, deviceUserId, punchedAt)`. A re-sent batch writes nothing new.
- For device punches the device is the clock (it is the evidence). A time later than receipt, or a device whose clock is off by more than the tenant's tolerance, is flagged `clock_drift` for review (52's list).

### Push receiver rules (if built)

- Mounted before session middleware; authenticates by **registered serial** through `normalizeSerialNumber()` (todo from spec 15); an unknown serial → rejected, counted in `UnknownSnHandshake`, rate limited; optional **per-device IP allowlist** (§12); plain-text responses the device expects; `Device.lastSeenAt` updated; payloads never logged at info level.

### File import

- `/attendance/devices` → Import punches (`device:map-users`): upload a file for a device → spec 41-style preview (rows, duplicates, unknown device users) → confirm. Unknown device users are kept as unmapped punches, **never discarded** (74 maps them).

### Processing

- New device punches enqueue recomputation of the affected dates (53), including already-processed ones. Punches for a **locked** date are stored and listed for HR (an override decision, 56) — never applied automatically.

## Notes

- Module: `attendance`. Device registration stays a platform action (spec 15).

## Testing

1. A file with 500 punches, 20 duplicates and 5 unknown device users → preview shows all three; confirm stores 480 new rows, unknown users' rows included; re-import → 0 new
2. Push receiver (if built): a normal batch → rows and `lastSeenAt`; the same batch again → no duplicates; an unknown serial → rejected, counted, rate limited; a session cookie alone authenticates nothing
3. Device local 09:05 at an Asia/Kolkata branch → stored 03:35Z
4. With an IP allowlist set, another IP is refused
5. A punch for a locked date is stored and listed for HR; no recomputation
6. UPDATE and DELETE on `PunchLog` are refused by the database
7. `npm run test`, `test:integration`, `lint`, `build` pass

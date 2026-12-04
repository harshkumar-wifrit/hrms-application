# Platform Console — Device Registry

## Overview

Super Admin registers biometric device serial numbers and assigns each to a tenant. This registry is what makes the `/iclock/*` endpoint safe: a device whose SN isn't here cannot push a single punch.

**Depends on:** 10

## Requirements

### Devices list (`/admin/devices`)

Reference: `ui-prototype/admin-devices.html`

- Table: serial number, label, model, assigned tenant, last seen, status
- Health derived from `lastSeenAt`: online (< 15 min) · stale (< 24 h) · offline
- Filter by tenant and status
- Page header shows the server URL to enter into the device's own settings, e.g. `https://api.example.com/iclock/`

### Register device dialog

- Serial number (unique across the whole platform), label, model, assigned tenant
- Serial numbers are stored normalised — trimmed, consistent case — so lookups can't miss on whitespace
- Audited (`device.register`, platform scope)

### Unknown SN tab

Handshakes from serials that are **not** registered, read from `UnknownSnHandshake`:

- Serial, last IP, hit count, first seen, last seen
- "Register this device" action that pre-fills the dialog with that serial
- This is the operational path: plug in a device, watch its SN appear here, register it

### Guard

`withPlatformAdmin` only. Tenants cannot register serial numbers — they only map users on devices we assigned them (spec 17).

## Notes

### Why tenants can't self-register serials

The SN is what resolves a punch to a tenant. If a tenant could claim any serial, they could claim a serial belonging to another tenant and receive their punches. Registration stays with us.

### Reassigning a device

Changing a device's tenant is allowed but must be audited loudly — it redirects a physical machine's data to a different company. Existing `PunchLog` rows keep their original `tenantId`; they are never rewritten.

## Testing

1. As `super_admin`, register a device → appears with status active and no last-seen
2. Duplicate serial → rejected with a field error
3. Register with surrounding whitespace / different case → normalised, and a second attempt is caught as a duplicate
4. As `tenant_admin`, hit `/admin/devices` → 403
5. Manually insert an `UnknownSnHandshake` row → it appears in the Unknown SN tab with its hit count
6. Use "Register this device" from that tab → dialog pre-filled, registration succeeds, row leaves the unknown list
7. Set `lastSeenAt` to 5 minutes ago → shows online; 2 hours ago → stale; 3 days ago → offline
8. Reassign a device to another tenant → audited, and existing punch rows keep the old `tenantId`
9. Empty, loading and error states render
10. `npm run build` passes

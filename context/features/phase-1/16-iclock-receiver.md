# ADMS Receiver — Ingest Device Punches

## Overview

The `/iclock/*` endpoint biometric devices push to. It resolves the tenant from the device serial number, stores raw punches immutably, and rejects anything from an unregistered serial. This is the entry point of the entire product.

**Depends on:** 15

## Requirements

### ⚠️ First: capture a real payload

ADMS is a vendor protocol and its exact wire format varies by manufacturer and firmware. **Before writing the parser**, either capture real traffic from the target device or get its integration documentation. Do not guess the format from this spec — the shape below is the typical pattern, not a specification.

Typical shape:

- Device polls `GET /iclock/cdata?SN=<serial>&options=all` to handshake and receive config
- Device posts attendance: `POST /iclock/cdata?SN=<serial>&table=ATTLOG` with tab-separated rows, roughly `userId · timestamp · status · verifyMode`
- Device polls `GET /iclock/getrequest?SN=<serial>` for pending commands
- Devices expect plain-text responses like `OK`, not JSON

### Endpoint behaviour

1. Extract the serial number from the query string
2. Look it up in `Device`. **Not found → reject**, record/increment `UnknownSnHandshake`, rate-limit that serial, and return the protocol's error response
3. Found → the device's `tenantId` becomes the tenant for every punch in that payload
4. Parse rows; store each as a `PunchLog` with `tenantId`, `deviceId`, `deviceUserId`, `punchedAt`, `direction`, and the untouched `rawPayload`
5. Update `Device.lastSeenAt`
6. Respond in the format the device expects

### Not user authentication

These routes bypass `withTenant` and `withPlatformAdmin` entirely. Devices have no session, no cookie, no user. They authenticate by registered serial number only — mount them on a separate router with their own middleware.

### Timestamps

Devices send local time with no timezone. Interpret it in the **tenant's** timezone, convert to UTC, and store UTC. Record the raw string in `rawPayload` so a wrong assumption can be corrected later.

### Idempotency

Devices re-send batches after network failures. The same punch arriving twice must not create two rows — dedupe on `(deviceId, deviceUserId, punchedAt)`.

### Unmapped users are kept, not dropped

A `deviceUserId` with no `DeviceUserMap` row still gets a `PunchLog`. It simply has no employee yet. Spec 17 surfaces these, and spec 18 picks them up once mapped. **Never discard a punch for being unmapped.**

### Simulator script

We have no device during development. Ship `scripts/simulate-device.ts` that posts realistic payloads for a given serial: a normal day, a duplicate batch, an unknown serial, and an unmapped user.

## Notes

### PunchLog is append-only

No update or delete path, in this spec or any future one. It is the evidentiary record that makes corrections auditable. (Guardrail 9.)

### Rate limiting matters here

The endpoint is public — anything on the internet can hit it. Rate-limit per serial and per IP, and keep unknown-SN handling cheap so it can't be used to hammer the database.

### Logging

Log rejections with serial and IP. Do not log full payloads at info level — they contain attendance data.

## Testing

Use the simulator for all of these.

1. Push a normal batch for a **registered** serial → `PunchLog` rows created with correct `tenantId`, and `Device.lastSeenAt` updated
2. Push the **same batch again** → no duplicate rows
3. Push from an **unregistered** serial → rejected, no `PunchLog` rows, an `UnknownSnHandshake` row created
4. Push from that unknown serial repeatedly → `hitCount` increments, rate limit engages
5. Push a punch for a `deviceUserId` with no mapping → `PunchLog` row still created
6. Verify `punchedAt` is stored in UTC and renders correctly for a tenant in `Asia/Kolkata`
7. Change a tenant's timezone, push again → new punches interpret in the new timezone; old rows are untouched
8. Confirm `rawPayload` holds the original unparsed content
9. Attempt to update or delete a `PunchLog` through any API → no such path exists
10. Hit `/iclock/cdata` with a valid session cookie but no serial → still rejected; sessions mean nothing here
11. `npm run test` passes, `npm run build` passes

# Web and Mobile Clock-In / Clock-Out

## Overview

"As an employee, I punch in from my phone and see immediately whether I am marked present, late or needing regularization." This spec lets an employee punch from the browser with a **server-side timestamp** (device time is never trusted), generalises the append-only `PunchLog` so it can hold web, mobile, device and imported punches, accepts punches made offline with their original time marked for review, and shows the provisional result of the day from the same evaluator nightly processing uses. It must absorb the shift-start burst the PRD sets as a target.

**Implements:** ATT-001, ATT-006 (break punches), §6.6 user story 1, §6.6 exception "clock drift or offline punches sync with the original device time marked for review", §14 "Attendance burst at shift start — absorb at least 10 punches per second sustained without loss", §12 principle 3 (idempotency keys), §11 `attendance_punch`, guardrail: `PunchLog` is append-only.
**Depends on:** 50, 23, 28

## Requirements

### `PunchLog` generalised (still append-only)

- Migration adds `source web | mobile | device | import`, `employeeId` (nullable — a device punch can arrive before its user is mapped), makes `deviceId` nullable, extends `PunchDirection` to `in | out | break_start | break_end | unknown`, and adds `capturedAt` (the client's claimed time, offline punches only), `idempotencyKey` (unique per tenant), `reviewFlags[]` and `clientMeta` (user agent and app version; no fingerprinting). Check constraints: a `device` punch has a `deviceId`; a `web`/`mobile` punch has an `employeeId`. Spec 28's revokes and trigger still refuse every UPDATE, DELETE and TRUNCATE.
- `punchedAt` for a live punch is the **server's time at receipt**.

### Punch API

- `POST /api/attendance/punches` (`attendance:check-in`, self): `{ kind, idempotencyKey, capturedAt?, location? }`. The employee comes from the session, never the body. The same key again returns the first result and writes nothing. Per-user rate limit.
- **Offline punches** (`capturedAt` present and older than 60 s): stored with `punchedAt = capturedAt` and the flag `offline_sync`, so the reviewer sees it (52's review list). `capturedAt` later than receipt → stored with the server time and the flag `clock_drift`. Older than the rules' `maxOfflineHours` (default 48) → refused with the window named and a pointer to regularization.
- The next expected kind is suggested from today's punches (in → out; break buttons only when `breakMode` is tracked; a break punch is refused otherwise).
- No audit row per punch: the punch is itself the immutable record (spec 28), and a punch is not a change to anything.

### Instant status (§6.6 user story 1)

- The response carries today's **provisional day** from `evaluateDay` (50) over today's punches so far: "In at 09:42 — late by 12 min (Morning 09:30 + 10 min grace, Attendance rules v3)", "Missing out punch" or "On time". It is labelled provisional; spec 53 writes the final day.

### ESS punch card (`/ess`)

- A large Punch in / Punch out button with today's punches, the provisional status and its explanation, and break buttons when tracked. Shown when the `attendance` module is on and the rules' `webPunch` is on for the employee (prototype: "the tenant allows web check-in"). One tap; usable at 360 px.

### Burst capacity

- The insert path is a single statement inside `tenantTransaction` with no read-modify-write. A repeatable load script (pinned devDependency) runs **10 punches per second for 10 minutes**: no lost or duplicated rows, write p95 under 1.5 s; numbers go to spec 76.

## Notes

- Location capture and the review list are spec 52; device and file punches are 73–74.
- Module: `attendance`.

## Testing

1. Punch in → row with the server's time; a client clock set two hours ahead changes nothing
2. The same idempotency key sent three times → one row, three identical responses
3. Offline punch three hours old → stored at that time with `offline_sync`; `capturedAt` in the future → server time with `clock_drift`; beyond `maxOfflineHours` → 400 naming the window
4. Instant status after a 09:42 punch on a 09:30 shift with 10 minutes' grace → "late by 12 min" with the rule
5. Break start and end recorded when breaks are tracked; refused with 400 when `breakMode` is none
6. An `employeeId` in the body is ignored; a user with no linked employee → 403; nobody can punch for someone else
7. UPDATE and DELETE on `PunchLog` are refused by the database for both runtime roles, new columns included
8. Burst script: 10 per second for 10 minutes → every row present, no duplicates, write p95 < 1.5 s
9. Module off → module-locked state; `webPunch` off → no card and the API answers 403
10. 360 px with no horizontal scroll (AC-07, punch part); keyboard operable; all five states
11. `npm run test`, `test:integration`, `lint`, `build` pass

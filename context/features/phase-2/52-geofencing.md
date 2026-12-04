# Geofencing and Punch Review

## Overview

Punches can be checked against the branch's location: a punch outside the fence is **accepted and marked for review, never rejected** (ATT-004). Location is personal data with a monitoring dimension the PRD sends to legal review (§13, D-12), so it is captured only at the moment of a punch, stored apart from the append-only punch so it can expire, shown only to HR and the employee, and switched off until a tenant enables it. This spec also builds the **punch review list** where managers and HR clear flagged punches (out of fence, offline, clock drift).

**Implements:** ATT-004 `[Config]`, §6.6 acceptance criterion 3, §6.6 business rule "location is captured at the moment of punch only, never continuously", §11 sensitive fields ("selfie images and punch coordinates — HR and the employee only — 90 days by default, configurable"), §13 "Employee monitoring (selfie, location) — needs legal review", §13 privacy requirements 1–2 (notice), D-12, AU-12 (retention, for punch coordinates only), §18 Phase 2 risk "geofence accuracy indoors".
**Depends on:** 51, 24, 44 (D-12)

## Requirements

### Configuration

- `Branch.latitude`, `Branch.longitude`, `Branch.geofenceRadiusMeters` (`[Config]`, default 200 — *placeholder, confirm in 44*), `Branch.maxAccuracyMeters` (default 100), edited on the branch sheet (`org:manage`) with typed coordinates and a "use my current location" helper.
- `attendance_rules.geofence: off | flag` (spec 50; default off).
- Tenant switch `locationCaptureEnabled` (default **off**). Turning it on (`settings:manage`) requires a reason confirming the customer's legal review (D-12) and is audited.

### Capture (only when both switches are on)

- At punch time only: one browser geolocation reading with its accuracy. No background, periodic or continuous capture (field attendance, ATT-010, is P2).
- The fence is the employee's branch **on that date** (as-of placement).
- Decision: inside when `distance − accuracy ≤ radius`; accuracy worse than `maxAccuracyMeters` → flag `location_imprecise` (no inside/outside call); otherwise outside → flag `out_of_fence` with a distance band ("1–5 km"). Permission denied or no reading → accepted with `location_unavailable`. **A punch is never rejected for location.**

### Storage and access

- Coordinates live in `PunchLocation { punchId, latitude, longitude, accuracyMeters, distanceMeters, result }`, **not** on `PunchLog`, so they can be deleted at the end of retention while the punch stays.
- New permission `attendance:read-location`: hr_admin (all), hr_executive (department). The employee always sees their own. Managers see the flag and the distance band only — the coordinates are **absent** from their responses (AC-01).
- Retention: tenant setting `punchLocationRetentionDays` (default 90). A daily job deletes older `PunchLocation` rows (a `DELETE` grant on that table only) and writes one audit row with the count (AU-12's "log of counts").
- Coordinates are registered with log redaction and never written to logs.

### Punch review list

- `/attendance/review` (new permission `attendance:approve`, scoped: hr_admin all, department_head department, manager team): punches flagged `out_of_fence`, `location_unavailable`, `location_imprecise`, `offline_sync`, `clock_drift`. A reviewer marks a punch reviewed with a note — a `PunchReview` row; **the punch itself never changes**. Unreviewed counts feed the manager board (69) and the pre-lock checklist (56).
- A flag never changes a day's status or pay by itself (PRD principle 2).

### Notice to employees (§13 privacy 1–2)

- The first time capture would happen, the employee sees a plain-language notice — what is captured, when, why, who can see it, how long it is kept — and acknowledges it once; the acknowledgement stores the time and the notice version. HR edits the text (versioned, audited).

## Notes

- Selfie capture (ATT-005) is P2 and not built.
- Module: `attendance`.

## Testing

1. **Given an out-of-fence punch, when it is saved, then it is accepted with a review flag and appears in the manager's exceptions list**
2. Inside the fence → no flag; 30 m outside with 50 m accuracy → inside; accuracy 400 m → `location_imprecise`
3. Location permission denied → punch accepted with `location_unavailable`
4. A manager's JSON for the punch has no coordinates (absent, not null); HR and the employee see them; HR Executive outside their department → 404
5. Retention: rows older than 90 days deleted by the job, one audit row with the count, `PunchLog` untouched
6. Switches off (the default) → no location requested, no `PunchLocation` rows
7. Marking reviewed writes a `PunchReview` with the note; the punch row is unchanged; a reviewer outside scope → 404
8. The notice is shown once; its acknowledgement stores the version and time
9. Log-redaction test: coordinates never reach a log line
10. All five states, 390px, keyboard
11. `npm run test`, `test:integration`, `lint`, `build` pass

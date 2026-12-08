# Spec 49 — Shift master and roster: progress

Branch `feature/relaxed-dev-password-policy` (the branch checked out when the work started). **Implemented and verified locally on PostgreSQL (2026-12-07); not owner-approved; nothing committed, pushed, merged or deployed. Not formally accepted.** Decisions: `decisions-made.md` → Spec 49 (D-49, 49-1 … 49-14).

Implements: ATT-003 (Partial — see below), PRD §6.6 shift input, §11 `shift_roster`, §17 area 5, PLT-007 lock checks, AC-01 isolation, RBAC-OVR-1 classification of the two new keys.

## Follow-up pass (2026-12-07, same branch, uncommitted, not owner-approved)

- **Default shifts can now be corrected, removed and reviewed** (decisions 49-15 to 49-18). The cause of "cannot remove or correct" was the database guard `shift_default_guard` (migration `20261208100000`), which refused every DELETE and any change except one end date. Migration `20261208100002_shift_default_corrections` keeps the rule and allows only: correcting the shift of a default that has not started, deleting a not-started default that is the latest in its scope, and reopening an ended default whose end is still ahead when nothing later exists. Applied to the local dev DB with `migrate deploy` (no reset, no trigger disabled).
- **API:** `PATCH /api/shifts/defaults/:id` (correct, `shift.default.corrected`), `POST /api/shifts/defaults/:id/remove` with `effectiveFrom` (`shift.default.removed` or `shift.default.cancelled`), `GET /api/shifts/defaults/history`. OpenAPI entries, audit-registry entries, response samples and AC-01 isolation cases added. Rotation steps naming another company's shift now return 404 (was 400 with the same wording as a missing shift).
- **UI:** the header action reads "Change default" once a default exists; each row has "Correct shift" (not-started defaults only) and "Remove default"; "Show default history" lists every change. Labels: Set default, Change default, Remove default.
- **Tests:** `shift-defaults.int.test.ts` (8), `shift-two-companies.int.test.ts` (9, two companies with different zones, times, breaks, defaults, branch timezones, rotations, assignments, overrides, bulk CSV and audit), plus the existing `shift-roster.int.test.ts`.
- **Dev DB walkthrough:** Priya Sharma's day-off override of 7 Dec 2026 (`cmxd0oj66000asou5elb3vtz0`) was removed through `DELETE /api/roster/overrides/:id` (204). Her audit row is kept. Shift codes W0O70I and W0O70IN are kept.

Known limitations, unchanged: a default that starts today cannot be replaced or removed today (decision 49-17); holiday calendars are not exercised in the two-company test (their own suite covers them); break-window, rest, split-shift and overtime rules are still not built.

## What exists

- **Schema** — migration `20261208100000_shift_master_roster`: `Shift` (identity, kind, status; placeholder migrated in place, IDs kept), `ShiftVersion`, `RotationPattern`, `RotationPatternStep`, `ShiftAssignment`, `ShiftDefault`, `RosterOverride`; `Branch.timezone / timezoneFrom / timezoneHistory`. Composite tenant FKs, CHECKs, GiST exclusion (no overlapping versions, assignments, defaults), immutability triggers, RLS + grants, role-grant back-fill. Follow-up `20261208100001_shift_roster_rotation_delete_grant` (decision 49-13). Both applied to the local dev DB after a verified cold backup (`C:/Users/hkhar/hrms-backups/dev-db-before-spec49`, outside the repo); `prisma migrate status` up to date.
- **Rules** — `packages/shared/src/shifts.ts` (timing validation, hours, rotation arithmetic, request schemas); `modules/shifts/zoned-time.ts` (IANA zone → UTC, DST gap/overlap); `schedule-rules.ts` (precedence) and `schedule-loader.ts` (`scheduleFor`, `scheduleForRange` — fixed number of queries, branch as of the date from employment history, holiday answer from spec 48).
- **API** — `/api/shifts` (`shift:manage`): shifts, versions, history, status, rotations (draft → publish), defaults, branch timezones. `/api/roster`: read (`attendance:read`, scoped) — roster week/month, options, schedule, assignments, one-day changes; change (`roster:assign`, per-person scope → 404) — assignments (create/end/cancel), one-day changes, bulk by filter or CSV (preview → confirm), CSV template. Every mutation audited; past/today changes publish `roster.changed`.
- **Registries** — OpenAPI entries + samples for all 32 routes, AC-01 sweep cases, `PERMISSION_ROUTES`, audit ledger, audit record names, tenant-scope / RLS model lists, override policy (A 15 · B 11), PRD matrix fixture, role templates.
- **Web** — `/attendance/settings` → Shifts tab (shifts with live hours, new version, history, activate/deactivate; rotations; defaults; branch timezones). `/attendance/roster` (week/month, date navigation, filters, desktop table with keyboard-operable day cells, mobile cards, assign, one-day change, bulk assign with template, upload, preview and confirm). Nav: "Roster", and Attendance settings for `shift:manage` too.

## Verification (this machine, local PostgreSQL only — Neon never contacted)

| Check | Result |
|---|---|
| `npm run lint` | clean |
| `npm run test` | API 1710/1710, web 242/242 |
| `npm run test:integration` (embedded Postgres) | 52 files, 2144 passed (33 todo) — includes `shift-roster.int.test.ts` 28/28 and the AC-01 sweep over every new route |
| `npm run build` | green (`/attendance/roster` built) |
| `node scripts/verify-traceability.mjs` | OK |
| Browser (scripted Chrome via playwright-core, outside the repo) | sign-in as seeded HR; Shifts tab; create fixed and overnight shifts with live hours and form validation; set company default; roster week/month; keyboard Enter opens a day; one-day change to Off; bulk preview by department; 390 px roster and Shifts tab with no horizontal scroll and cards on mobile; no console errors |

Browser walkthrough left data in the local dev DB: shifts `W0070I` and `W0070IN`, a company default from 7 Dec 2026, and a one-day Off for Priya Sharma on 7 Dec 2026 (all audited; versions and defaults cannot be deleted by design).

## Not done / dependencies

- **Spec 50** (attendance rules, policy groups and day evaluator) — locally implemented on 2026-12-08; see `context/spec-50-progress.md`. It adds policy-driven weekly offs and attendance thresholds to the Spec 49 schedule loader. Live punch processing and recomputation remain in later specifications.
- **Spec 53** (attendance recomputation) — not built: `roster.changed` has no listener yet.
- **Spec 56** (attendance lock screen) — not built: locks are enforced from the existing `PeriodLock` table.
- P1/P2 items not built: break-window enforcement, rest/compliance rules, split shifts, multiple shifts a day, overtime (49-14).
- Spec 49 did not add employment type or grade filters. Spec 50 adds policy-group management with department, branch and designation filters; `Employee` still has no employment-type field, so that filter was not fabricated.
- Pre-existing drift, not fixed: the Prisma schema does not declare the GIN index `Task_ownerUserIds_idx` (migration `20261204100000`), so `prisma migrate diff` proposes dropping it. Left out of the spec 49 migration.
- Pending for acceptance: owner sign-off on the OPEN decisions, the Neon integration run (migrations, RLS), CI, review and commit.
EOF
echo ok
## Roster redesign: Assignments view (2026-12-07, same branch, uncommitted, not owner-approved)

- **Roster tab** opens on **Assignments** (one row per employee: name, code, shift, timing, effective from/to, status, actions). **Calendar** is the existing week/month roster, unchanged in what it decides (overrides, holidays, rotations). Header actions: Assign shift (employee picker, or the row's Change shift), Bulk assign. Filters: search, department, branch, shift, status. Row actions: View details, Change shift, End assignment (active, open-ended only), Assignment history.
- **Statuses** come from the dates on the tenant clock: active (covers today, open or later end), upcoming (starts after today), ended (finished before today), unassigned (no explicit assignment). A default applying today is shown as "Default"; without one, the date columns read "Not Assigned" and "No End Date" marks an open-ended assignment.
- **Calendar labels** show the shift's name, not its code.
- **Minimum backend change (additive, backward compatible):** one new read, `GET /api/roster/assignment-table` (`attendance:read`, scoped like `/api/roster`). It reads `ShiftAssignment`, `ShiftVersion` and `scheduleForRange` (source `default`). No table, no migration, no write path and no scheduling rule changed. Other existing endpoints are unchanged; the assignment history uses the existing `GET /api/roster/assignments`.
- **Registries:** OpenAPI entry and sample (`rosterAssignments.table`), AC-01 route case, unit tests (`assignment-table.test.ts`, 9 cases) and integration tests (`shift-assignment-table.int.test.ts`, 4 tests: statuses and default display, change and end keep history, filters, department scope, tenant isolation, 403 for no role).
- **Verified locally** (embedded Postgres, never Neon): `npm run lint`, `npm run test` (API 1719, web 243), `npm run test:integration` (55 files, 2183 passed), `npm run build`, and a browser walkthrough as the seeded HR user at 1280 px and 390 px: assign (overlap refused with a reason), change shift, end, history, details, filters, calendar, no page overflow on mobile, no console errors except the expected 409 from the overlap refusal.
- **Permission note:** the seeded Tenant Admin (`super_admin` template) does not hold `roster:assign`, so the assign header actions are hidden for that account, as before. Use the seeded HR account to assign.
- **Open:** the browser walkthrough left assignments in the local dev DB (Kavya Iyer 7 Dec 2026 – 31 Jan 2027, Rohit Malhotra upcoming from 1 Feb 2027, Sneha Reddy ended 31 Jan 2027, and Rahul Verma upcoming). Assignments can be ended, not deleted, once started (existing rule).

# Spec 50 — local progress and verification

**Status:** implementation complete and locally verified on 2026-12-08. Formal owner, domain and legal acceptance is pending. Nothing was committed, pushed, merged or deployed.

**Branch:** `feature/owner-permissions-shift-roster`.

## Verification run (2026-12-08)

| Check | Result |
|---|---|
| End Policy impact integration (`end-policy-impact.int.test.ts`) | **Passed** 7 of 7: company-wide loss counts every active employee; entity policy keeps its own employees covered; web-attendance loss when the fallback has web punch off; a superseded version is refused; the open-ended gap; date-not-after-today, date-not-after-start, malformed date (400) and non-attendance type (409); attendance-period gap and entity-over-company coverage; employee without the read permission gets 403 |
| End Policy impact at headcount (`end-impact.perf.test.ts`) | **Passed.** 101 / 501 / 1,001 employees: 2.0 s / 5.9 s / 8.6 s; all affected counts match the database. No response-time target exists yet. |
| Full integration suite | **Passed** 64 files, 2,396 tests, 33 todo, 0 failing (one clean run). The earlier intermittent worker fast-fail crashes did not recur in this run; their root cause is still not determined. |
| Not tested | The gap-end branch of `uncoveredTo` (a later same-scope version bounding the gap). The database's no-overlap constraint prevents an open-ended version from having a later one in its scope, so no legal state reaches this branch. It needs a decision on what the rule should do before it can be tested. Accuracy against real employee history (future moves, hires) is an estimate by design and was not compared with a real dataset. |

## Implemented

- Added `EmployeeGroup` and effective-dated `EmployeeGroupMembership`. Groups have unique tenant codes, name and status; employees can have only one active membership for any date because PostgreSQL enforces a GiST exclusion constraint. Membership transfers close the previous range and preserve history. APIs support create, edit, deactivate/reactivate, employee search, individual/bulk assignment, transfer, end membership and group history. Routes use `policy:configure`, tenant-scoped Prisma access and audited mutations.
- Added group scope to the existing policy engine. `policyScopeFor(employeeId, date)` resolves effective employee placement and group. Specificity is group → branch → entity → company, with the existing roster/shift schedule taking precedence for schedule-derived values.
- Registered `attendance_rules` and `attendance_period` with strict schemas, company/entity/branch/group scopes as applicable, validation, effective-date resolution, preview, history and audit. Attendance resolution has no silent defaults: no published policy produces `POLICY_NOT_CONFIGURED`. The version timeline can end the latest version on a chosen date; an older published version can be copied to a new draft as the rollback path.
- Added two starter policy drafts on new tenant initialization only: Standard Attendance Policy and Monthly Attendance Cycle. They stay drafts for review and are not added to existing companies. The optional 09:30–17:30 / 30-minute compensation example is user-loadable and editable; the shift is set separately.
- Added the shared attendance-period calculator and a pure `evaluateDay` function. It handles schedule, holiday, punches, leave, regularization/correction and resolved rules; duplicate punches; fixed/tracked paid/unpaid breaks; rounding; late/early thresholds; flex arrival compensation; overnight/flexible shifts; holidays and weekly offs; work on off days; fractions, flags and detailed explanations. No Prisma or system clock import is present. Fixed expected inputs/results live in `evaluate-day.cases.ts`.
- Extended the Spec 49 schedule loader to use attendance-policy weekly offs while preserving roster overrides and Spec 48 holiday behavior. Added attendance policy group/period categories, sectioned policy forms, hour/minute inputs, weekday/monthly selectors, period preview, group management/history and the decision-precedence disclosure.
- OpenAPI descriptions/samples, API error handling, tenant-scope/RLS/route-audit/route-isolation registries, factories and PRD traceability were updated.

## Database and backup

- Migration: `prisma/migrations/20261210100000_attendance_rules_groups/migration.sql`.
- Applied only to local `hrms_dev` at `127.0.0.1:54328`, PostgreSQL 18.4. The repository's local-database guard was used; no Neon or hosted database was contacted.
- Before applying it, a custom-format backup was created and verified at `apps/api/.dev-db-backups/hrms-dev-pre-spec50-2026-12-08T06-33-53-953Z.dump` (about 0.63 MiB). The folder is ignored by Git.
- Final `prisma migrate status`: 45 migrations found, schema up to date. `prisma validate` passes.

## Verification results

| Command/check | Result |
|---|---|
| `npm test` | API: 118 files, 1,827 passed; web: 22 files, 262 passed. |
| `npm run test:integration --workspace=apps/api` | Embedded local PostgreSQL: 60 files, 2,344 passed, 33 todo, 0 failed. |
| `npm run lint` | Pass. |
| `npm run build` | Pass; shared, web and API production builds complete. |
| `prisma validate` | Pass. |
| `prisma migrate status` | Pass; local schema is up to date. |
| Local browser | The visible browser showed `http://localhost:3000/login?next=%2Fess%2Froster`. No signed-in workflow was tested. Computer-use instructions prohibit automating authentication dialogs, so Settings/group UI browser acceptance is pending. |

The full integration suite includes route isolation, tenant-scope and RLS checks for the new tables, HR permission checks, group lifecycle/history, overlap prevention, policy no-fallback, schedule threshold validation, deactivation date boundary and audit reason. The pure evaluator suite has 42 expected-result cases/checks and verifies the module has no Prisma or system-clock dependency.

## PRD and acceptance checklist

| Requirement area | Status |
|---|---|
| Group CRUD, effective membership, transfers, bulk assignment, history and audit | Implemented and locally tested. |
| Membership overlap protection and tenant/RLS isolation | Implemented at database and API levels; integration tests pass. |
| Attendance and period policy configuration/versioning/preview | Implemented on the existing policy engine; integration tests pass. |
| Starter templates | Two editable drafts for newly created tenants; no silent publish or overwrite. |
| Evaluator cases, deterministic output, no Prisma/clock | Implemented; unit tests pass. Domain review remains pending. |
| Settings/group frontend workflows | Implemented and production build passes; signed-in browser walkthrough pending. |
| Employment-type filter | Not available: the current Employee model has no employment-type field. Existing department, branch and designation filters are provided. |
| Live punches/nightly processing/regularization/registers/actual attendance locks | Deferred to later specs. |
| Formal owner, domain and legal review | Pending. |

## Deferred and open

- A domain expert must approve the evaluator case table, precedence, fraction rules, explanation text and flex-arrival interaction. Legal/compliance must review the provisional defaults; this implementation makes no statutory-compliance claim.
- Sign in manually and walk through `/settings?tab=policies`, `/settings/policies/employee-groups` and `/attendance/policies` in the local browser. The browser automation restriction is the reason this was not completed here.
- Live punch capture, overnight processing jobs, regularization and attendance registers, actual period locking, payroll integration, overtime, salary deductions, leave accrual, penalties and all Spec 50 deferred roadmap items are not implemented in this work.
- Nothing was committed, pushed or merged; owner acceptance is still required.

## Local URLs

- `http://localhost:3000/settings?tab=policies`
- `http://localhost:3000/settings/policies/employee-groups`
- `http://localhost:3000/attendance/policies`

## Timeline correction pass (2026-12-08, local, manual review pending)

Status: implemented locally; **no automated tests were run in this pass** (by instruction). Pending manual testing and the automated stage.

**Implemented**
- Migrations `20261211100000_policy_cancelled_status` and `20261211100100_policy_timeline_rules` applied to local `hrms_dev` (127.0.0.1:54328, PostgreSQL 18.4) with `npm run db:migrate`. `prisma migrate status`: 50 migrations, database schema up to date. Prisma Client regenerated (`prisma generate`, 7.10.1). Not applied to Neon.
- Backup before applying: `C:/Users/hkhar/OFFICE/hrms-db-backups/hrms_dev-before-policy-timeline-20261208-165346.dump` (pg_dump custom format, 919 TOC entries verified with `pg_restore --list`, SHA-256 in the matching `.sha256` file). Outside the repository.
- Cycle start day change is now refused by the `attendance_period` publish check with a clear message (`cycleStartDay`), shown in preview as an issue. Reason: the period calculator is stateless, so a change from day 1 to day 26 effective on an old-cycle boundary let the new period overlap the old one. A transition-period model is required before such changes can be published (not built).
- Attendance Rules and Attendance Period tables use their own column sets (Rules: Policy Name · Apply To · Effective From · Effective To · Status · Actions; Period: adds Cycle Start and Lock After Days).
- Policy History timestamps show day, month, year and time in the organisation's timezone (`formatDateTimeIn`); stored timestamps unchanged.
- End Policy warning is shown unless a live company-wide version covers the day after today (previously any later company-wide version suppressed it). No affected-employee count is shown.
- `apps/web/src/lib/session.ts`: removed a leftover fragment of an old function body that caused "Return statement is not allowed here" (line 43).

**Verified by reading only**
- Cancel for the Study superseded future version (1 Jan 2027): its state is "Upcoming" (not in force, starts after today), so Cancel is offered; the service accepts it (not started, no earlier version to restore). The timeline constraint is satisfied because cancelling clears `effectiveTo`.
- A superseded future version does not block publishing a current version: placement ends the new version the day before it, and it is preserved.

**Pending manual testing**
- Publish a valid attendance policy effective today in Study; check the resulting end date (it ends the day before any preserved future version) and the coverage message.
- History dialog timestamps in the organisation's timezone.
- End Policy warning on branch, entity, group and company-wide versions.
- Employee: "Attendance is not configured yet. Please contact HR." until a policy with web attendance is published; then Clock In/Out appears on the dashboard and My Attendance.

**Known limitations / open**
- No transition period for cycle start day changes (see above); a model change is needed.
- Stateless period calculator: planned lock dates follow the policy in force on each date only.
- End Policy warning uses today + 1 as the coverage date; a later chosen end date is not re-checked in the warning.
- Coverage gaps are not computed per employee; the warning is a plain rule, not a count.
- Existing `hrms_dev` contains many QA tenants from earlier spec 51 runs; they were not modified.

**Pending automated testing (later stage)**
- Unit tests for the period validation message (`attendance-rules` type) and the End Policy warning rule; integration tests for the cancelled status, the timeline constraint and the guard transitions. To check at that stage: whether any existing test expects a cycle-start change to be accepted (not verified in this pass).

## Cycle transitions, Attendance Period preview and End Policy impact (2026-12-08, local, untested)

Status: implemented locally. **No automated tests, type checks, lint, builds or browser runs were done in this pass (by instruction).** Manual review is pending. Nothing was committed, pushed, merged or stashed.

### 1. Cycle start-day transitions (no new table)

- The transition is **derived**, not stored. `attendancePeriodOnTimeline(date, timeline)` in `packages/shared/src/attendance-period.ts` is the only period calculation. The API, the attendance resolver and the preview all call it, so every consumer sees the same boundaries.
- Rule for a date: the version in force sets the cycle. Its regular period runs from the latest cycle start on or before the date to the day before the next one. If that cycle start falls before the version's effective date, the period starts on the effective date: this is the **transition period**. The period never runs past the next version's effective date or the end of its own version, so periods cannot overlap, and a version with no successor is open-ended.
- Example (the illustrative case, computed by the same function): cycle day 1 → day 26, lock 7 days, effective 1 Jan 2027:

| Period | Start | End | Note |
|---|---|---|---|
| Previous period (cycle day 1) | 1 Dec 2026 | 31 Dec 2026 | unchanged |
| Transition period | 1 Jan 2027 | 25 Jan 2027 | derived; planned lock 1 Feb 2027 (7 days) |
| New regular period | 26 Jan 2027 | 25 Feb 2027 | planned lock 4 Mar 2027 |
| Following period | 26 Feb 2027 | 25 Mar 2027 | |

- Lock dates use the version that owns the period (the new version for the transition period). Days after the end of a period are the lock-after days.
- Leap years and month lengths: cycle days are limited to 1–28, so every month has a start; the functions use UTC calendar arithmetic (`latestCycleStartOnOrBefore`, `firstCycleStartAfter`, `isCycleStart`). Year transitions are covered by the same arithmetic.

**Effective-date rules** (`lib/policy/types/attendance-rules.ts`, `checkCycleTransition`; judged against the version in force the day before the change):
1. A change that keeps the cycle start day (lock days or name only) is not restricted here, as before.
2. A cycle change must take effect **after today** in the tenant's time zone. Past and current periods are never rewritten.
3. It must take effect on **the first day of a period under the cycle currently in force** (a cycle start), so the old cycle closes cleanly. Otherwise the refusal names the next eligible date.
4. If a later scheduled version changes the cycle again, its effective date must be a cycle start of the new cycle. Otherwise the refusal names that version.
5. Locked periods: the existing `findLockBlockingChange` check still applies to every publish, cancel and end.

The old blanket refusal of any cycle change was removed. The publish registry hook now receives `{ today, replacingId }` (`PolicyPublishContext`).

### 2. Attendance Period preview

- The review step of the Attendance Period sheet shows the cycle as the server computes it: current cycle day, new cycle day, effective date, transition period, next attendance period, planned lock date, and the next eligible date when a date is refused. The refusal message itself names the next eligible date.
- Preview data comes from `preview.attendancePeriod` in `POST /api/settings/policies/:type/preview`. The client no longer computes periods (the three client-side calls to `previewAttendancePeriods` were removed).
- The details dialog no longer shows a client-side period list; its cycle and lock columns are unchanged.

### 3. End Policy impact

- New read-only route `GET /api/settings/policies/versions/:id/end-impact?effectiveFrom=YYYY-MM-DD` (`modules/settings/end-impact.ts`, guard `policy:configure`, described in OpenAPI, included in the isolation sweep).
- Method: for each **active** employee (the legacy owner record excluded, per OWN-1), the existing resolver runs on the day before the stop date with the normal scope (`policyScopeFor`: entity, branch, group), and on the stop date with the ending version's level removed, to find what would really apply afterwards. Counts are labelled as estimates from current assignments.
- Output: employees who would have no attendance rules afterwards; employees who would lose web attendance (Clock In / Clock Out) when the version had it on; the uncovered start and end (the end is the start of a later version in the same scope, if any). Attendance periods report uncovered days only and never count employees: "Clock In and Clock Out are not disabled by this change."
- The warning is no longer the old "company-wide covers tomorrow" check. The dialog (`DeactivateDialog` in `settings/policies-tab.tsx`, enabled with `impact` on the Attendance pages) calls the route when the date changes, shows warnings and issues, and disables the action when the date is unusable.
- Confirmation re-checks on the server: `deactivateVersion` now refuses an end date on or before today (in addition to the existing "after the version started" and locked-period checks).
- Known limits: the per-employee scan is one resolver round-trip pair per active employee (acceptable for pilot size, not for thousands); future hires and moves are not predicted; the "later version" bound uses the version's own scope only.

### 4. Timeline security

- Migration `prisma/migrations/20261212100000_policy_history_guard` replaces `policy_version_guard()` (same rules as `20261211100100`) and adds:
  - any change to a published version's coverage (end date, status, or a newly published start) is refused when it would change a day inside an unreopened `PeriodLock` (checked for `hrms_app` and `hrms_platform` only);
  - a version that has already started cannot be cancelled (one-day margin for time zones);
  - an end date cannot precede its start;
  - a published draft cannot take effect inside a locked period.
- Retroactive publishing into unlocked days remains allowed, because the product allows it with a warning; the database only protects closed periods.
- Published configuration, version history, audit rows, historical resolution and RLS are unchanged. No row was edited by SQL. Study tenant policies were not touched.
- Cancelling a future version still restores the earlier version only up to the cancelled start (the existing `cancelInTx` logic, unchanged).

### Database

- Backup before migration: `C:/Users/hkhar/OFFICE/hrms-db-backups/hrms_dev-before-policy-history-guard-20261208-171114.dump` (pg_dump custom format; `.toc.txt` alongside lists 919 entries, the same count as the earlier verified backup).
- Applied to local `hrms_dev` (127.0.0.1:54328) with `npm run db:migrate`. A `prisma migrate dev` process from an earlier attempt was hung and holding Prisma's advisory lock; it was stopped before the successful run. `prisma migrate status`: 51 migrations, database schema up to date. `prisma generate` was run afterwards.
- **Open item:** the successful `migrate dev` run printed Prisma's prompt "Enter a name for the new migration". That prompt means Prisma sees a difference between `schema.prisma` and the migration history. No migration folder was created (the list shows only the new migration), but the drift must be reviewed before the Neon run. This was not investigated further (no automated checks were run).

### Files changed in this pass

- `packages/shared/src/attendance-period.ts` (timeline calculator), `packages/shared/src/policies.ts` (preview `attendancePeriod`, `PolicyEndImpact`, end-impact query schema)
- `apps/api/src/lib/policy/registry.ts` (publish context), `apps/api/src/lib/policy/types/attendance-rules.ts` (transition rules, `longDate`)
- `apps/api/src/modules/attendance/attendance-policy.ts` (period resolver uses the timeline)
- `apps/api/src/modules/settings/attendance-cycle-preview.ts` (new), `end-impact.ts` (new), `policy-service.ts`, `routes.ts`, `openapi.ts`
- `apps/api/src/openapi/samples/settings.ts`, `apps/api/src/test-support/route-cases.ts`
- `prisma/migrations/20261212100000_policy_history_guard/migration.sql` (new)
- `apps/web/src/app/(dashboard)/settings/policies-tab.tsx` (End dialog), `policy-version-sheet.tsx` (cycle preview), `attendance/policies/attendance-policy-list.tsx`
- `context/prd-traceability.md` (note only; no status changed), this file

### API changes

- `POST /api/settings/policies/:type/preview`: response gains `attendancePeriod` (null for other types).
- `GET /api/settings/policies/versions/:id/end-impact?effectiveFrom=` (new, read-only).
- `POST /api/settings/policies/versions/:id/deactivate`: an end date on or before today is now a 400 on `effectiveFrom`.
- Publishing an attendance-period cycle change: allowed when valid under section 1; otherwise a field error on `effectiveFrom` with the next eligible date.

### Reused

Spec 33 policy engine and resolver, the period-lock reader, the policy timeline service, the attendance-period calculator (now timeline-based), the existing policy sheet and dialogs, spec 49 `policyScopeFor`, and the spec 51 employee attendance path (unchanged).

### Not changed (spec 51 preserved)

Today's Attendance card, My Attendance, Clock In/Out, breaks, server timestamps, offline sync, idempotency, the evaluator, overnight shifts, PunchLog (immutable), tenant permissions, and the "Attendance is not configured yet. / Please contact HR." message. No policy was published for the Study tenant.

### Remaining limitations

- Stateless attendance locking is still not built: no period is locked by a cycle change; the planned lock date is only displayed.
- The derived transition uses the timeline of the scope that owns the day. A company-wide cycle change that is cut by an entity-level version is not cross-checked across scopes.
- Entity-level and company-level cycle timelines are resolved per scope; mixed-scope cycle overlap rules are not checked beyond the scope's own versions.
- End-impact counts are for the active employee population at request time; they are estimates.
- `policy-attendance-view.ts` still exports `periodPreviewInput` (now unused by the app; kept because its unit test exists).
- Existing unit or integration tests that expect the old blanket refusal of cycle changes, or the old end-impact warning text, will need updating in the automated stage.

### Manual testing (no automated test run)

1. Sign in as an HR admin at `http://localhost:3000/login`, open `http://localhost:3000/attendance/policies/period`.
2. Edit an Attendance Period version. Change Cycle Start Day from 1 to 26 and Effective From to a date after today on a day 1 (for example 1 Jan 2027). Press Review: the panel should show the transition period and the next period. Try an effective date mid-month: expect a message naming the next eligible date.
3. Use the three-dot menu → End Policy on the active Attendance Rules version: choose a date; the dialog should show the estimated affected-employee count (or "No employee is expected to lose attendance coverage"). Choose today or earlier: expect the action to be disabled with a message.
4. Check Policy History timestamps still use the organisation time zone.
5. Confirm employee attendance (`Attendance & Leave → My Attendance`, Today's Attendance) still behaves as before with and without an applicable policy.

### Future automated regression coverage (not run)

- Unit: `attendancePeriodOnTimeline` for every start day pair 1–28, leap and non-leap Februaries, year turns, a transition starting on a cycle start, multiple future cycle changes, lock days, and gaps.
- Unit: `checkCycleTransition` rules (after today, cycle start, later version alignment) with the `longDate` message text.
- Integration: publish/replace/cancel/end sequences under the new guard (including lock-blocked and retroactive-unlocked cases); `policy_version_guard` refusals for locked days, started cancels and inverted ranges; end-impact counts for branch, entity, group and company scopes with a fallback.
- Route isolation for `GET .../end-impact` (already added to `route-cases.ts`; its own-tenant case expects 409 for a non-attendance type, to be confirmed).

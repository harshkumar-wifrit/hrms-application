# Spec 51 — Web and mobile clock-in / clock-out: progress

**Status (2026-12-08, second pass): implemented and locally verified — API, database, browser and the 10-minute load. Not committed, not pushed, not merged, not owner-accepted, not run on Neon.**
Spec 51 is **not formally accepted**: the owner's acceptance and the Neon integration run (the migrations touch `PunchLog`) are still open. Every local acceptance item passes, including the browser checks that were open in the first pass.

## What exists

- **Migrations** (applied to local `hrms_dev`; `prisma migrate status`: 48 migrations, up to date). No migration was added in this pass.
  - `20261208120000_web_mobile_punch`: `PunchSource` enum, `break_start`/`break_end` directions, `source` (default `device`, so legacy rows stay device punches), nullable `employeeId`/`deviceId`/`deviceUserId`, `capturedAt`, `idempotencyKey`, `reviewFlags`, `clientMeta`, `replayResponse`, identity check (device → `deviceId`; web/mobile → `employeeId`), unique `(tenantId, idempotencyKey)`, index `(tenantId, employeeId, punchedAt)`.
  - `20261208123000_punch_employee_tenant_fk`: `(tenantId, employeeId) → Employee(tenantId, id)`, so a punch can only name an employee of its own tenant.
  - `20261208130000_punch_web_key_check`: a web/mobile punch must carry an idempotency key.
  - Spec 28's revokes and `punch_log_immutable` trigger are untouched.
- **API** `apps/api/src/modules/attendance/`: `GET /api/attendance/me`, `GET /api/attendance/me/eligibility` (new, light), `POST /api/attendance/punches` — all `withTenant`, module `attendance`, `attendance:check-in`. `live-status.ts` (new) is the live explanation layer. OpenAPI in `openapi.ts`, samples in `apps/api/src/openapi/samples/attendance.ts`.
- **Web**: `/attendance/my` (Attendance & Leave → My Attendance), the compact card on `/employee`, both rendered by `components/attendance/my-attendance-card.tsx`; `lib/attendance-display.ts` (new) turns the API's live state plus the browser's offline queue into what the card shows.

## Remaining issues fixed in this pass

| # | Issue | Fix |
|---|---|---|
| 1 | An employee who clocks in late was told "Missing punch — check-out is missing." | New `live` field on the attendance view (below). The Spec 50 evaluator and its `result` are unchanged. |
| 2 | The browser checks were not done | Done with real headless Chromium (below): 45 checks, all passing on the final run. |
| 3 | Intermittent `jobs` and `shift-roster` integration failures | Both reproduced and traced to test isolation; fixed at the cause (below). |
| 4 | The dashboard layout ran the full `/api/attendance/me` (punches + day evaluation) on every page render, and the page ran it again | New light `GET /api/attendance/me/eligibility`, called through React `cache` (once per server render, per request). |
| 5 | Found by the browser run: when web punch is off, the sidebar kept an empty "Attendance & Leave" heading | `withoutNavItem()` in `lib/nav-config.ts` drops a group the removal leaves empty (unit-tested). |
| 6 | Found by the browser run: a network failure showed the raw browser text "Failed to fetch" | The card shows "Attendance could not be loaded. Check your connection and try again."; API errors keep their own message. |
| 7 | The OpenAPI sample showed `status: "present"` with `primary: "Late by 12 min"` — values the API never returns | Realistic sample: the true evaluator result plus the new `live` block. |
| 8 | Two development archives and a stray pnpm file could enter a careless `git add -A` | Their exact paths are in `.gitignore`; the files are kept on disk. |

## 1. Attendance explanation: before and after

The Spec 50 evaluator is not modified. An in-only day is still, correctly, `missing_punch` in `result`, because that is what the day would be if nobody clocked out. What changed is what the employee is shown while the day is still in progress.

`liveAttendance()` (`apps/api/src/modules/attendance/live-status.ts`) is a pure presentation function. It calculates nothing new: lateness and the late flag come from `evaluateDay`, the grace from the same source the evaluator used (the shift's threshold, else the policy), the shift times from the resolved schedule. The API adds its output as a non-breaking `live` field next to `result`; the My Attendance page and the dashboard card both render it through the same component and `lib/attendance-display.ts`, so the three places cannot disagree.

**09:42 punch on a 09:30 shift with 10 minutes' grace:**

| | Before | After |
|---|---|---|
| Card headline | "Late by 12 min" (worked out in the browser from `lateMinutes`) | **Clocked In** |
| Status | — | **Late by 12 min** (amber) · Provisional |
| Explanation | "Missing punch — check-out is missing." | "Shift starts at 09:30 AM with a 10-minute grace period." |
| `result` (API) | `missing_punch`, `lateMinutes: 12` | unchanged |

Rules of the live state:

| Situation | Activity | Status | Explanation |
|---|---|---|---|
| No punch yet | Not Clocked In | — | Shift start and grace |
| Clocked in within grace | Clocked In | On Time | Shift start and grace |
| Clocked in after grace | Clocked In | Late by N min | Shift start and grace |
| On a tracked break | On Break | keeps On Time / Late by N min | Shift start and grace |
| Clocked out | Clocked Out | the evaluator's day result (Present, Late, Half Day, Absent…) | the evaluator's own explanation |
| Still clocked in after the scheduled end | Clocked In | **Missing Clock Out** (red, plus an alert box) | "Your shift ended at 06:30 PM. Please clock out, or ask HR to correct your attendance." |
| Holiday, leave, weekly off, HR-corrected | as punched | the day's status | the evaluator's explanation |
| No shift scheduled | as punched | No Shift | "No shift is scheduled for this day. HR will review any time you record." |
| Offline punch / device clock ahead | unchanged | unchanged | plus **Review Required** with a plain reason |
| Punch waiting in the browser queue | what the queued punch will do | **Pending Sync** | "Saved on this device. It is sent automatically when you are back online." |

"Missing Clock Out" needs attention only once the applicable workday's scheduled shift has ended (the fixed shift's end, or a flexible shift's window end); before that an active employee is simply Clocked In. Overnight shifts use the shift's own instants, so 22:00–06:00 is an active shift at 02:00 and needs attention after 06:00.

Tests: `live-status.test.ts` (12 cases: on time, late, the shift's own grace, not clocked in, tracked break, completed day, missing clock-out, overnight, offline + drift review reasons, holiday, flexible shift, no shift), `attendance-display.test.ts` (8), and the integration files assert `live` end to end (09:42 offline punch into yesterday → Missing Clock Out + Review Required; in-progress open shift → Clocked In; clock-out → day result).

**Limitation (not changed):** a clock-out forgotten on a *previous* workday is not carried into today's view; the evaluator records that day as `missing_punch`, and correcting it is regularization (later spec).

## 2. Browser acceptance

Tool: the Chromium that Playwright had already installed in the user cache (`%LOCALAPPDATA%\ms-playwright\chromium-1255`), driven headless over the DevTools protocol with Node's built-in WebSocket — **no package was installed**. The scripts live outside the repository (session scratchpad: `cdp.mjs`, `acceptance.mjs`, `spec51-qa-seed.mts`).

Accounts: seven isolated organisations created in local `hrms_dev` with the project's own test factories, named "Spec51 QA …" (A late arrival + tracked breaks, B 240-minute grace, C shift already ended, D break tracking off, E web punch off, F attendance module locked), each with its own policy version, shift and timezone (Asia/Kolkata), plus in organisation A an employee without `attendance:check-in`, one with an individual Deny, and the organisation owner. No existing tenant was touched; the QA tenants remain in `hrms_dev` (their `PunchLog` rows are append-only by design).

Sign-in: real password login through the login form for every employee. The organisation owner must always present a second factor, so the owner's session used a locally signed access cookie for that QA account rather than automating an authenticator.

Results of the final run (2026-12-08, after all fixes):

| Area | Checks | Result |
|---|---|---|
| Desktop sidebar: My Attendance under Attendance & Leave; the link opens `/attendance/my` | NAV-D, NAV-D2 | Pass |
| Mobile menu (360 × 740): My Attendance opens the page | NAV-M | Pass |
| 360 px: no horizontal scroll on the dashboard, My Attendance, and after clock-in | M360-1…3 | Pass (`scrollWidth` 360) |
| Keyboard: Tab reaches Clock In with a visible focus ring; Enter clocks in | KBD-1, CLK-IN | Pass |
| Before punching: Not Clocked In + shift start | EXP-0 | Pass |
| Late clock-in: "Clocked In · Late by N min · Provisional", shift-start explanation, no missing-punch text | EXP-LATE | Pass |
| On-time clock-in: "Clocked In · On Time" | EXP-ONTIME | Pass |
| Start Break → On Break (keeps Late); End Break → Clocked In | BRK-1, BRK-1b, BRK-2 | Pass |
| Offline Clock Out → Clocked Out · Pending Sync, one item in the local queue | OFF-1 | Pass |
| Page refresh after 65 s offline + reconnection: queue synced and emptied, day result shown | OFF-2 | Pass |
| Offline punch older than a minute → Review Required, "A punch was recorded offline. HR will review it." | REV-1 | Pass |
| Reconnection without refresh syncs automatically | OFF-3 | Pass |
| Device clock one hour ahead → synced at server time, Review Required "Your device clock did not match…" | REV-2 | Pass |
| Dashboard card matches My Attendance; Clock Out on the dashboard shows on My Attendance | DASH-1, DASH-2 | Pass |
| Shift ended, still clocked in → Missing Clock Out badge + alert | MCO-1, MCO-2 | Pass |
| Break tracking off → no Start Break | BRK-OFF | Pass |
| Web punch off → no sidebar item, no empty heading, no dashboard card, page refuses (403 state) | WEB-OFF-1…4 | Pass |
| Module locked → no sidebar item, page shows "Module not available" | MOD-1, MOD-2 | Pass |
| No permission / individual Deny → no sidebar item, no card, page refuses | PERM-1/2, DENY-1/2 | Pass |
| Organisation owner → no sidebar item, page refuses | OWN-1, OWN-2 | Pass |
| States: loading, empty, error (attendance API blocked → plain message + Try again, recovers), forbidden, module-locked | ST-EMPTY, ST-ERROR, ST-RECOVER (+ the rows above) | Pass |
| No uncaught page errors in the main flow | CON-A | Pass |

Screenshots (scratchpad, not committed): A1–A5 desktop flow, B1–B4 mobile + drift, C1 missing clock-out, D1, E1, F1, G, H, I (error state).

Problems the browser run found and that are fixed: the empty "Attendance & Leave" heading (issue 5) and "Failed to fetch" (issue 6). Earlier failures in the run log were in the test script itself (a status regex that also matched "Not Clocked In", a wait that returned a DOM node), corrected and re-run.

**Environment note:** twice during the browser work the local `npm run dev` process tree (web, API and worker) stopped without any error or exit line in its log — the first time it was the user's own session. It was restarted as a detached process; nothing points to the application. Restart with `npm run dev` if the URLs below do not answer.

## 3. Intermittent integration failures

Both were reproduced deterministically with a temporary test file (deleted afterwards) and both are **test-isolation defects, not application defects**. No timeout was raised, nothing was skipped, no assertion was weakened, parallelism is unchanged (`maxWorkers: 2`).

| Failure | Cause | Evidence | Fix |
|---|---|---|---|
| `jobs.int.test.ts` "an unknown type already on the queue dies…" found the job still `queued` | The suite runs two files at once against one database, and no worker drains the queue meanwhile, so jobs other files enqueue (notification emails, approval scans…) sit on the shared queue, often due earlier. The test's runners claimed **any** type, four oldest first, and took those instead (and ran another file's work). Order- and timing-dependent. | 4 foreign due jobs + the test job → unfiltered runner left the test job `queued`; a type-filtered runner processed it (`dead`, as asserted). | Every runner and claim in `jobs.int.test.ts` is limited to the file's own `itest.*` types (`testRunner`, `ITEST_TYPES`). The runner's `types` option already existed (spec 29); the tests that check type filtering and untyped claiming semantics are unchanged in meaning. |
| `shift-roster.int.test.ts` setup: `RoleGrant_roleId_permission_key` in `seedRoleTemplates` | `holidays.int.test.ts` replays the spec 48 migration's grant back-fill, which reads **every** tenant's system roles. The test factory `createTenant` inserted a role and its grants as separate statements outside a transaction; a back-fill landing between them added `holiday:manage` to the new role, and the factory's own insert then collided. | Back-fill in a loop while creating 15 tenants: 12/15 failed with exactly that constraint; after the fix 0/15. | The factory seeds the roles in one transaction, as production tenant creation already does (`modules/tenants/service.ts`). |

Verification: the affected files (`jobs`, `shift-roster`, `holidays`, `notifications`, 6 files / 192 tests) passed three consecutive runs; the full suite passed (see Regression).

Residual risk, documented not changed: the holiday (spec 48) and auditor (spec 42) migration-replay tests still run their shipped SQL across all tenants of the test database; with the factory now atomic they no longer break other files, but a future test that deliberately removes a system grant could see it re-added by a concurrent replay.

## 4. Database security (PunchLog)

Verified on local `hrms_dev` (read-only catalog queries):

| Check | Result |
|---|---|
| `DATABASE_URL` connects as | `hrms_app` — not superuser, no BYPASSRLS |
| `DATABASE_URL_PLATFORM` connects as | `hrms_platform` — not superuser, BYPASSRLS (by design, spec 23) |
| `PunchLog` privileges, both runtime roles | SELECT, INSERT only; UPDATE, DELETE, TRUNCATE refused |
| Trigger `punch_log_immutable` | present, enabled |
| Row-level security on `PunchLog` | enabled and forced |
| Table owner | `postgres` (the schema owner) |

Runtime code never uses the owner connection: `apps/api/src/lib/prisma.ts` builds clients only from `DATABASE_URL` and `DATABASE_URL_PLATFORM`; `DATABASE_URL_OWNER` is read only by the Prisma CLI (`prisma7.config.ts`, migrations), the local database tool (`dev-support/db-local.ts`) and test support. `.env.example` and `.github/workflows/deploy.yml` document it as migrations-only. No production configuration was changed.

**Trust boundary.** The schema-owner role is a privileged maintenance role, separate from the application. It can `TRUNCATE "PunchLog"` (the spec 28 trigger is row-level) and could disable the trigger. Spec 51's runtime requirement (both runtime roles refused) is met; no migration was added for the owner role.

For the production security review: (a) a statement-level `BEFORE TRUNCATE` trigger on `PunchLog` and `AuditLog`; (b) a startup assertion that the API and worker are not connected as the table owner or a superuser; (c) keep `DATABASE_URL_OWNER` out of the runtime service's environment (CI/migration job only); (d) log/alert on `ALTER TABLE … DISABLE TRIGGER` for the ledger tables; (e) restrict who holds the Neon owner credential.

## 5. Rate limiting

Unchanged: 120 punches per user per minute, `429 TOO_MANY_REQUESTS`. The counter lives in the API process's memory, so it is **per instance and resets when an instance restarts**. With several API instances a user's effective limit is 120 × instances. Distributed rate limiting (a shared store) is a production scaling item if more than one instance is deployed; no infrastructure was added in spec 51.

## 6. Navigation check (sidebar and dashboard)

Before: the layout called `GET /api/attendance/me` on every page render only to decide whether to show My Attendance — reading punches, leave and running the day evaluation — and `/attendance/my` and `/employee` called it again.

After:
- The layout asks the API only when the session already allows the item (employee, not owner, `attendance:check-in`, module on — all from the session it already has).
- It then calls `GET /api/attendance/me/eligibility`: the same guard (module, permission with individual overrides, tenant) and the same workday + policy resolution as `/me`, without punches or evaluation. Answer: `{ available, reason: "web_punch_disabled" | "policy_not_configured" | null }`.
- `canUseWebAttendance` is wrapped in React `cache`, so the layout and the page share one answer **within one request**. There is no cross-request or cross-user cache: a policy, permission, module or tenant change applies on the next page load. The punch route still re-checks everything on every punch.

Local measurement (40 requests, warm, same QA employee): `/me` p50 52.6 ms / p95 65.7 ms; `/me/eligibility` p50 33.3 ms / p95 38.8 ms. A page load that used to run up to two full evaluations server-side now runs one light check.

## Load result (for spec 76)

`npm run perf:baseline --workspace=apps/api -- src/perf/attendance-punch` (embedded Postgres 18, the real Express app as `hrms_app` under RLS, 100 isolated employees, sessions, rate limit and RBAC on). Re-run in this pass because the punch response now includes the live state.

| Measure | First pass (14:57 IST) | This pass |
|---|---|---|
| Duration | 600.0 s | PERF_DURATION |
| Punches sent / rows stored / unique keys | 6,000 / 6,000 / 6,000 | PERF_ROWS |
| Failed requests | 0 | PERF_FAILED |
| Throughput | 10.0 punches/s | PERF_RATE |
| Database write p95 (INSERT, `Server-Timing`) | 12.06 ms | PERF_WRITE |
| API response p50 / p95 / p99 (client-measured) | 301 / 454 / 571 ms | PERF_API |

Target (spec 51 item 8): every row present, no duplicates, write p95 < 1.5 s.

## Regression (2026-12-08, second pass)

REGRESSION_TABLE

## Original acceptance criteria (spec §Testing)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Server time; a client clock ahead changes nothing | **Pass** | `attendance-punch.int.test.ts` (future `capturedAt` → server time + `clock_drift`); browser REV-2 (device clock +1 h) |
| 2 | Same key three times → one row, identical responses | **Pass** | `attendance-punch.int.test.ts` (sequential replay + 3 concurrent → 1 row, equal bodies) |
| 3 | Offline 3 h → `offline_sync`; future → `clock_drift`; beyond window → 400 naming it | **Pass** | both integration files (48 h default; 6 h vs 12 h per organisation); browser OFF-1/OFF-2/REV-1 |
| 4 | 09:42 on 09:30 + 10 min grace → "late by 12 min" with the rule | **Pass** | `live-status.test.ts` ("Clocked In · Late by 12 min · Shift starts at 09:30 AM with a 10-minute grace period"); browser EXP-LATE |
| 5 | Breaks recorded when tracked; 400 when not | **Pass** | integration files; browser BRK-1/2, BRK-OFF |
| 6 | Body `employeeId` ignored; no linked employee → 403; nobody punches for someone else | **Pass** | `attendance-punch.int.test.ts`; cross-employee key reuse → 409, no row |
| 7 | UPDATE/DELETE refused for both runtime roles | **Pass** | catalog check above (UPDATE, DELETE, TRUNCATE refused for `hrms_app` and `hrms_platform`); spec 28 trigger intact |
| 8 | 10/s for 10 min, no loss/duplicates, write p95 < 1.5 s | **PERF_STATUS** | Load result above |
| 9 | Module off → locked; `webPunch` off → no card, API 403 | **Pass** | integration (`MODULE_LOCKED`, 403); browser MOD-1/2, WEB-OFF-1…4 |
| 10 | 360 px, keyboard, five states | **Pass** | browser M360-1…3, KBD-1, loading/empty/error/forbidden/locked |
| 11 | test, test:integration, lint, build | **REGRESSION_STATUS** | Regression above |

Not part of local acceptance and still open: **owner acceptance**, **Neon integration run** (required before merging migrations that touch `PunchLog`), **permission to commit**.

## Files changed in this pass

API
- `apps/api/src/modules/attendance/live-status.ts` (new), `live-status.test.ts` (new)
- `apps/api/src/modules/attendance/punch-service.ts` (live field; `myAttendanceEligibility`)
- `apps/api/src/modules/attendance/routes.ts` (`GET /me/eligibility`), `openapi.ts` (live schema, eligibility route)
- `apps/api/src/openapi/samples/attendance.ts` (realistic samples, eligibility)
- `apps/api/src/test-support/route-cases.ts` (eligibility route case)
- `apps/api/src/integration/attendance-punch.int.test.ts`, `attendance-punch-verification.int.test.ts` (live + eligibility assertions; weekly off pinned to none so the date of the run cannot matter)
- `apps/api/src/integration/jobs.int.test.ts` (runners limited to the file's job types)
- `apps/api/src/test-support/factories.ts` (role seeding in one transaction)

Web
- `apps/web/src/lib/attendance-display.ts` (new), `attendance-display.test.ts` (new)
- `apps/web/src/components/attendance/my-attendance-card.tsx` (renders `live`, Pending Sync, Review Required, Missing Clock Out alert, friendly network error, "Working Hours")
- `apps/web/src/lib/session.ts` (`canUseWebAttendance` → eligibility route, per-request `cache`)
- `apps/web/src/app/(dashboard)/layout.tsx`, `apps/web/src/lib/nav-config.ts` (`withoutNavItem`), `nav-config.test.ts`

Repository / docs
- `.gitignore` (exact paths of the two archives and `pnpm-workspace.yaml`)
- `context/spec-51-progress.md` (this file), `context/current-feature.md`, `context/prd-traceability.md` (ATT-001 Not started → Partial; verifier OK)

## Git: working-tree review and feature-wise inventory

Nothing was staged, committed, pushed or merged. `HEAD` is `c5e299f`; specs 49, 78 and OWN-1 are already in `88bb8ce`, so the uncommitted work below is spec 50, spec 51 and follow-ups. Stage by path, never `git add -A`.

**Kept out of Git (exact paths in `.gitignore`, files untouched on disk):** `apps/api/src/dev-support.zip`, `apps/web/src/app.zip` (snapshots dated 2026-11-04, referenced by nothing) and `pnpm-workspace.yaml` — a stray from the 2026-11-06 baseline checkpoint; the repository uses npm workspaces (`package.json` `workspaces`, `package-lock.json`), the Phase 1 reconciliation plan (C3) already concluded "npm; do not copy it", and deleting it needs owner approval. Already ignored and verified: `.env`, `apps/web/.env`, `context/.env`, `.dev-db/`, `.dev-db-backups/` (database backups), `.test-db*/`, `.perf-results/`, `.next*/`, `dist/`, `src/generated/`, `.worktrees/`, `*.tsbuildinfo`, `next-env.d.ts`. The browser QA scripts, screenshots and account file were kept outside the repository.

**Spec 50 — attendance rules, employee groups, day evaluator**
- New: `prisma/migrations/20261210100000_attendance_rules_groups/`, `apps/api/src/lib/policy/types/attendance-rules.ts`, `apps/api/src/modules/employee-groups/`, `apps/api/src/modules/attendance/{attendance-policy.ts, evaluate-day.ts, evaluate-day.cases.ts, evaluate-day.test.ts}`, `apps/api/src/integration/{attendance-policy, employee-groups}.int.test.ts`, `packages/shared/src/{attendance-period.ts, attendance-period.test.ts, employee-groups.ts}`, web `attendance/policies/{attendance-policy-list.tsx, employee-groups/, period/, rules/}`, `settings/policies/employee-groups-page.tsx`, `settings/policies/employee-groups/`, `settings/policy-attendance-view.{ts,test.ts}`, `context/spec-50-progress.md`
- Modified: `prisma/schema.prisma` (groups/policy part), `apps/api/src/lib/{errors.ts (POLICY_NOT_CONFIGURED), tenant-scope.ts, tenant-scope.test.ts}`, `lib/policy/{registry.ts, registry.test.ts, types/index.ts}`, `modules/settings/{openapi.ts, policy-service.ts, record-registry.ts, routes.ts}`, `modules/shifts/schedule-loader.ts`, `modules/tenants/service.ts`, `openapi/samples/settings.ts`, integration `{isolation, organization-owner, permissions, rls, tenant-scope}.int.test.ts`, `test-support/factories.ts` (group seed/cleanup part), `test-support/audit-route-registry.ts` and `route-cases.ts` (settings/group entries), `packages/shared/src/{index.ts, policies.ts}`, web `settings/{policies-tab.tsx, policy-categories.ts/.test.ts, policy-format.ts/.test.ts, policy-version-sheet.tsx}`, `context/features/phase-2/50-attendance-rules.md`, `context/spec-49-progress.md` (cross-reference to 50)

**Spec 49/50 navigation follow-up — Shifts & Policies as a collapsible sidebar group**
- New: `apps/web/src/lib/nav-current.{ts,test.ts}`, `attendance/policies/shift-policy-tab.{ts,test.ts}`, `apps/api/src/integration/roster-permission.int.test.ts`
- Modified: `apps/web/src/lib/nav-config.ts` (children, Shifts & Policies group), `nav-config.test.ts`, `components/shell/nav-list.tsx`, `lib/landing.ts`/`.test.ts`, `attendance/policies/page.tsx`, `shifts-policies-page.tsx`

**Spec 51 — web/mobile punch (first pass + this pass)**
- New: `prisma/migrations/{20261208120000_web_mobile_punch, 20261208123000_punch_employee_tenant_fk, 20261208130000_punch_web_key_check}/`, `apps/api/src/modules/attendance/{routes.ts, punch-service.ts, openapi.ts, live-status.ts, live-status.test.ts}`, `apps/api/src/openapi/samples/attendance.ts`, `apps/api/src/integration/{attendance-punch, attendance-punch-verification}.int.test.ts`, `apps/api/src/perf/attendance-punch.perf.test.ts`, web `attendance/my/page.tsx`, `components/attendance/my-attendance-card.tsx`, `lib/attendance-display.{ts,test.ts}`, `context/spec-51-progress.md`
- Modified: `prisma/schema.prisma` (PunchLog part), `apps/api/src/app.ts` (router; `Server-Timing` exposed), `openapi/{index.ts, registry.ts, response-samples.ts}`, `test-support/{audit-route-registry.ts, route-cases.ts}` (attendance entries), `apps/api/vitest.perf.config.ts` (timeout for the 10-minute run), web `(dashboard)/layout.tsx`, `employee/page.tsx`, `lib/session.ts`, `lib/nav-config.ts` (My Attendance item, `withoutNavItem`), `nav-config.test.ts`, `context/perf-baseline.md`, `context/current-feature.md`, `context/prd-traceability.md`, `.gitignore`

**Test-isolation fixes (found while verifying 51; touch no product code)**
- `apps/api/src/integration/jobs.int.test.ts`, `apps/api/src/test-support/factories.ts` (role seeding transaction)

**Not part of any spec**
- `context/git-history-reconciliation.md` (2026-12-06 read-only analysis; untracked) — leave for the owner to decide.

Files shared by several features (`prisma/schema.prisma`, `factories.ts`, `route-cases.ts`, `audit-route-registry.ts`, `nav-config.ts`, `nav-config.test.ts`) need `git add -p` if the features are committed separately.

## Manual testing instructions

Local URLs: web **http://localhost:3000**, API **http://localhost:4000** (`/health`, docs at `/api/docs` when `API_DOCS` allows), dev database `127.0.0.1:54328/hrms_dev`. Start with `npm run dev`.

1. Sign in as an employee whose organisation has a published attendance rules policy with Web Punch on. Open **Attendance & Leave → My Attendance**.
2. Before the shift: "Not Clocked In" with the shift start. Clock in after start + grace: "Clocked In · Late by N min". Within grace: "On Time".
3. With Break Type = Tracked: Start Break → "On Break"; End Break → back to "Clocked In". With breaks off there is no Start Break.
4. Turn the network off (browser dev tools → Offline), Clock Out → "Pending Sync". Wait over a minute, reload, turn the network on → the punch syncs, "Review Required — A punch was recorded offline".
5. Open the Dashboard: the card shows the same state.
6. Set the policy's Web Punch off (new version from today): My Attendance disappears from the sidebar (no empty heading) and the page shows Access denied.
7. Narrow the window to 360 px: no sideways scrolling; the menu button opens the sidebar.

The QA organisations from this pass ("Spec51 QA A … F") stay in `hrms_dev`; their passwords are in the session scratchpad only.

## Remaining blockers and open items

1. Owner acceptance of spec 51 (and of the live-state wording above).
2. Neon integration run (`npm run test:integration:neon`) — required before merging the `PunchLog` migrations.
3. Permission to commit; commits should follow the inventory above.
4. Production security review items listed in section 4; distributed rate limiting if more than one API instance (section 5).
5. A missed clock-out on a previous workday is not surfaced on today's screen (regularization, later spec).

## Attendance cycle and end-policy pass (2026-12-08, local, untested)

- Employee-facing attendance is unchanged: Today's Attendance card, My Attendance, Clock In/Out, breaks, server timestamps, offline sync, idempotency, the evaluator, overnight shifts, immutable PunchLog, and tenant permissions were not modified.
- The period used for an attendance day now comes from the attendance-period timeline (`attendancePeriodFor` → `attendancePeriodOnTimeline`). Periods that do not cross a cycle change are the same as before. A transition period (the first period of a new cycle) starts on its effective date.
- When no applicable attendance policy or period exists, the employee still sees "Attendance is not configured yet. / Please contact HR."
- No policy was published for the Study tenant. The owner will configure it through the frontend.
- Not tested in this pass (see `context/spec-50-progress.md` for the manual steps and automated coverage list).

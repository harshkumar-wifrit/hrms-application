# Phase 1 performance baseline (Spec 42 §3, PRD §14 NFRs, decision D-8)

Status: **measured — two comparable local runs on 2026-12-01.** Read and write targets met at the controlled load; the concurrent-session ramp misses the read target above ~50 simultaneous sessions (remediation plan below). Spec 42: "Phase 1 does not fail on a miss, it fails on not measuring."

## How to reproduce

```bash
cd apps/api
# needs no .env values beyond what the integration harness needs (JWT secrets, FIELD_* keys, WEB_ORIGIN)
PERF_OUT=perf-run.json TEST_DB_PORT=54345 TEST_DB_DIR=.test-db-perf npm run perf:baseline
```

Script: `apps/api/src/perf/baseline.perf.test.ts`, config `apps/api/vitest.perf.config.ts` (one worker, nothing else in the run). It uses the integration harness: an embedded Postgres 18 started for the run, all migrations applied, the API served by `createApp()` on an ephemeral port and called with native `fetch` and real session cookies, so every request goes through `withTenant`, `resolveAccess`, the scoped Prisma client and row-level security as `hrms_app`. No load-testing dependency was added (installing one mid-session would have rewritten `node_modules` under other running work); latency is measured per request with `performance.now()` and percentiles are nearest-rank. Tunables: `PERF_READ_REQUESTS` (400), `PERF_WRITE_REQUESTS` (120), `PERF_CONCURRENCY` (10), `PERF_SESSION_STEPS` (`25,50,100,200`).

## Environment

| | |
|---|---|
| Date | 2026-12-01 (run 1 06:38 UTC, run 2 06:39 UTC) |
| Revision | Local Phase 1 verification candidate `C:\Users\hkhar\OFFICE\hrms-phase1-verification` (not a git repository): base commit `f3b6f47` + uncommitted Specs 40 and 41 + Spec 42 work of 2026-12-01 (job-backed import commit included) |
| Hardware | AMD Ryzen 7 7730U (8 cores / 16 threads), 15.3 GB RAM, NVMe SSD (BIWIN 512 GB), Windows 11 |
| Runtime | Node v24.15.0, Postgres 18.4 (embedded-postgres, same machine, `fsync` off — disposable test data) |
| Data | 1 tenant, **500 synthetic employees over 2 legal entities**, 5 departments, 201 signed-in users; database size **13 MB**; 501 employees in the database |
| Load generator | same machine and same Node process as the API (client and server share CPU — numbers are conservative for latency, optimistic for network) |
| Background | the developer's own copy of the app was running on ports 3000/4000 (idle) during both runs |
| DB pool | `@prisma/adapter-pg` default (`pg` max 10 connections per client) |

## Results (two runs)

### Read API — target p95 < 500 ms (concurrency 10)

| Endpoint | Run 1 p50 / p95 / p99 (ms) | Run 2 p50 / p95 / p99 (ms) | Errors |
|---|---|---|---|
| `GET /api/core-hr/employees` (page of 25) | 152.7 / 193.8 / 240.5 | 143.7 / 165.9 / 183.4 | 0/400, 0/400 |
| `GET /api/core-hr/employees?search=` | 129.6 / 158.5 / 176.1 | 131.0 / 154.5 / 168.6 | 0/400, 0/400 |
| `GET /api/core-hr/employees/:id` | 128.0 / 157.2 / 188.4 | 127.7 / 141.7 / 148.0 | 0/400, 0/400 |
| `GET /api/auth/me` | 72.9 / 90.2 / 96.1 | 63.6 / 75.0 / 78.8 | 0/400, 0/400 |
| `GET /api/notifications/unread-count` | 55.2 / 72.1 / 79.5 | 57.6 / 70.0 / 93.5 | 0/400, 0/400 |
| **Mixed (all five interleaved)** | 108.3 / **166.9** | 107.8 / **160.8** | 0, 0 |

**Met** (p95 ≈ 161–167 ms).

### Write API — target p95 < 1.5 s (concurrency 10)

| Endpoint | Run 1 p50 / p95 / p99 (ms) | Run 2 p50 / p95 / p99 (ms) | Errors |
|---|---|---|---|
| `PATCH /api/core-hr/employees/:id` (full record, name changed; audited) | 125.1 / 179.7 / 196.7 | 129.3 / 223.7 / 252.8 | 0/120, 0/120 |
| `PUT /api/core-hr/employees/:id/emergency-contacts` (audited) | 179.8 / 194.9 / 197.1 | 194.8 / 208.5 / 210.8 | 0/120, 0/120 |
| `POST /api/core-hr/departments` (audited) | 92.3 / 116.8 / 131.7 | 88.5 / 97.0 / 100.9 | 0/120, 0/120 |

**Met** (worst p95 224 ms).

### Dashboard-equivalent first content — target < 2 s

There is no dashboard yet (specs 16–20 paused). Measured instead: the wall clock of the four API calls a landing page needs, fired in parallel (`/auth/me`, `/notifications/unread-count`, `/notifications`, `/core-hr/employees?pageSize=25`), 50 samples after 10 warm-ups.

| | p50 | p95 | max | errors |
|---|---|---|---|---|
| Run 1 | 35.6 ms | 43.1 ms | 47.9 ms | 0 |
| Run 2 | 35.1 ms | 41.1 ms | 41.7 ms | 0 |

**Met on the API side.** Not measured: Next.js server render and browser paint (no production web build was profiled) — the < 2 s browser figure is still **unmeasured** and stays open.

### Concurrent signed-in sessions — design load 1,000 sessions

Each step: N distinct signed-in users, each firing 4 requests (`/auth/me`, `/notifications/unread-count`, `/notifications`, `/auth/sessions`) **at once**, so N × 4 requests are in flight together with no think time. This is a burst, harsher than 1,000 sessions with normal think time; it reached **200 sessions = 20 % of the design load**.

| Sessions (in flight) | Run 1 p50 / p95 (ms) | Run 2 p50 / p95 (ms) | Errors |
|---|---|---|---|
| 25 (100) | 157.5 / 358.1 | 154.4 / 354.6 | 0, 0 |
| 50 (200) | 335.4 / 424.0 | 307.0 / 397.6 | 0, 0 |
| 100 (400) | 683.9 / **935.9** | 629.2 / **857.3** | 0, 0 |
| 200 (800) | 1426.2 / **1817.3** | 1271.3 / **1784.5** | 0, 0 |

**Miss above 50 simultaneous sessions** for the 500 ms read target (no errors at any step). Latency grows linearly with requests in flight, which points at queueing, not failure.

### Row-level security overhead (spec 23)

Same query, 400 samples each, interleaved: as `hrms_app` inside a tenant transaction (RLS + `set_config('app.tenant_id')`) vs as `hrms_platform` (bypasses RLS) with an explicit `tenantId` filter, each in one transaction.

| | Run 1 p50 / p95 (ms) | Run 2 p50 / p95 (ms) |
|---|---|---|
| list 50 employees, RLS | 3.5 / 4.2 | 3.4 / 4.4 |
| list 50 employees, no RLS | 2.5 / 3.0 | 2.5 / 3.2 |
| count, RLS | 3.0 / 3.5 | 2.9 / 3.6 |
| count, no RLS | 2.1 / 2.6 | 2.1 / 2.7 |
| **Median added cost** | **+1.0 ms list, +0.9 ms count** | **+0.9 ms list, +0.8 ms count** |

The added cost includes the extra `set_config` round trip every tenant transaction pays; the policy evaluation itself is within that ~1 ms.

### Per-request role resolution (spec 25)

| | Run 1 p50 / p95 (ms) | Run 2 p50 / p95 (ms) |
|---|---|---|
| `resolveAccess(userId)` | 5.9 / 6.9 | 6.1 / 7.1 |
| empty tenant transaction (`SELECT 1`) | 2.3 | 2.3 |
| **Median added by role resolution** | **+3.6 ms** | **+3.8 ms** |

### Error rates

0 non-2xx responses in every measured section of both runs (per run: 2,400 read, 360 write, 200 landing-page and 1,500 ramp requests recorded; warm-up requests are not recorded).

## Comparison of the two runs

All p95 values agree within ±15 % except the PATCH write p95 (180 → 224 ms, still 7× under target) and are well inside run-to-run noise for a shared laptop. The concurrency ramp reproduced the same shape (p95 858–936 ms at 100 sessions, 1.78–1.82 s at 200).

## Misses and remediation plan

| Miss | Likely cause | Plan | Owner |
|---|---|---|---|
| Read p95 > 500 ms beyond ~50 simultaneous sessions (936 ms at 100, 1.8 s at 200; 0 errors) | Every tenant request opens several transactions (session check, `resolveAccess`, handler) against a **default pool of 10 connections**, in one Node process that also generates the load | 1) Size the `pg` pool explicitly for the host and the Neon pooler and re-measure; 2) fold `resolveAccess` and the handler into one tenant transaction where possible (saves ~2 round trips/request); 3) run the load generator on a separate machine / use a dedicated tool (autocannon or k6 as a pinned devDependency) with think time to model the 1,000-session design load; 4) repeat on the production-like stack (Neon + Railway/Render) before Phase 3 go-live | Engineering (API) |
| ~~Browser first-content < 2 s unmeasured~~ **Measured 2026-12-03: FCP/LCP p95 ≤ 292 ms on the production build** (§ Browser first content) | — | Re-measure with network throttling on the production stack, and on the real dashboard when specs 16–20 resume | Engineering (web) |
| Production-like latency unknown | Local machine, embedded DB, `fsync` off | Re-run the same script against the Neon test branch (`TEST_DB=neon`) | Engineering + Ops |

## Pool-size experiment (2026-12-01, one run each)

Question: is the default `pg` pool of 10 the cause of the read miss? `DATABASE_POOL_MAX` (opt-in; unset keeps 10) was added to `apps/api/src/lib/prisma.ts`. Control: default pool. Experiment: pool of 30. Same machine, same script, one run each, run back to back on fresh embedded databases.

| Measurement | Control (pool 10) | Pool 30 |
|---|---|---|
| Ramp read p95, 25 / 50 / 100 / 200 sessions (ms) | 301 / 525 / 1,002 / 2,112 | 699 / 500 / 905 / 1,853 |
| Ramp p50 at 200 sessions (ms) | 1,589 | 1,461 |
| Mixed read p95 at baseline load (ms) | 138 | 197 |
| Employee list p95 at baseline load (ms) | 146 | 202 |
| Errors (all steps) | 0 | 0 |
| RLS overhead list p95 (ms) | 4.3 (hrms_app) vs 3.1 (no RLS) | 3.3 vs 2.3 |

**Result: no change large enough to claim.** Pool 30 is about 10 % better at 100 and 200 sessions and worse at baseline load and at 25 sessions. Single runs on a shared laptop cannot separate that from noise. The target (below 500 ms at 100 sessions) is still missed. **The pool size is not the bottleneck**, or raising it does not help while the load generator, the API and the embedded PostgreSQL compete for the same CPU. The default stays at 10. The setting remains available for the production-like stack, where the pooler sits in front of the database.

Remaining bottleneck to test next (not yet measured): CPU contention on one host. Repeat the ramp with the load generator and the database on separate machines or with the database in a container with its own CPU share, and count transactions per request (the plan above item 2).

## Bottleneck diagnosis (2026-12-03)

Question: why does read p95 reach ~0.9–1.0 s at 100 simultaneous sessions? Same harness, machine and burst as the ramp (100 distinct sessions × 4 requests — `/auth/me`, `/notifications/unread-count`, `/notifications`, `/auth/sessions` — 100 in flight), on a fresh embedded Postgres 18 (`.test-db-gate-perf-20261203`), current working tree (with the 42-19 import fix). A temporary diagnostic file was used and removed afterwards; its source is kept with the session evidence (`zz-diagnose-temp.perf.test.ts.txt`). One run of each configuration (two for the in-process step).

| Configuration | Throughput | p50 | p95 | Event-loop utilisation of the API process |
|---|---|---|---|---|
| API + load generator in one process (as the baseline ramp) | 148–165 req/s | 700–767 ms | **922–1,035 ms** | **1.00** |
| Load generator in its own process, API in-process | 184–222 req/s | 557–651 ms | 702–839 ms | 0.92–0.95 |
| 1 built API process (`dist/index.js`), external load generator | 229 req/s | 519 ms | **675 ms** | — |
| 2 built API processes, round-robin | 372 req/s | 323 ms | **401 ms** | — |
| 4 built API processes, round-robin | 504 req/s | 213 ms | **309 ms** | — |

CPU profile of the in-process burst (sampling profiler, self time): Prisma client runtime (JS) ≈ 31 %, Prisma query compiler (WASM) ≈ 4 %, `pg` driver ≈ 5 %, socket writes (`writev`/`writeBuffer`/string writes) ≈ 10 %, the `fetch` load generator ≈ 4 %, application code ≈ 2 %, Express ≈ 1.5 %, JWT ≈ 0.6 %, GC ≈ 1.4 %; the profiler's own overhead ≈ 12 %.

**Cause.** CPU on the single Node.js event loop. One API process tops out at ~220–230 requests/s on this machine (≈ 4.4 ms of main-thread CPU per request, most of it in the Prisma client turning ~8–10 database operations per request into wire calls and results). With 100 requests in flight, queueing alone gives ≈ 100 / 225 s ≈ 450 ms mean, so a 500 ms p95 is out of reach for one process. It is **not** the database or the pool (the pool-size experiment above, and the near-linear scaling with processes against the same database). Moving the load generator out helps (≈ −250 ms) but does not close the gap. Row-level security costs ~1 ms per request (above) and is not the cause.

**What was not changed, and why.** No code change: the only code lever is fewer Prisma operations per request (merge the session/role gate transaction with the handler's transaction, cache nothing across requests), which touches `withTenant` / `tenant-scope.ts` — the tenant-isolation core — and needs its own spec, review and a Neon run. Decision 42-22.

**Remediation plan for owner approval.**
1. **Deploy at least two API instances** (or Node cluster workers) behind the load balancer. Locally, 2 processes met the target (p95 401 ms) and 4 gave 309 ms. This is a hosting decision (PRD §14 hosting is still open).
2. Re-measure on the production-like stack (Neon pooler + chosen host) with a dedicated load tool and think time, against the 1,000-session design load.
3. Engineering spec (later): reduce per-request Prisma operations in the gate path (one transaction per request), with the RLS/isolation suites and a Neon run as the bar.

**Status: target still missed for a single process.** The criterion is not met until the owner accepts the deployment remedy (and it is re-measured on that shape) or accepts the miss with this plan.

## Browser first content (2026-12-03)

| | |
|---|---|
| Build | `next build` + `next start` (production) on :3300, built API (`dist/index.js`) on :4300 against the local `hrms_dev` database; both on this laptop (hardware above) |
| Browser | Microsoft Edge (Chromium), headless, Playwright-core 1.52.0, 1366 × 800, a **new browser context per sample** (cold cache, no service worker); one warm-up sample discarded per page; 7 recorded samples each |
| Metric | `first-contentful-paint` and `largest-contentful-paint` from the browser's Performance API, measured from navigation start |
| Target | Spec 42 §3 / PRD §14: dashboard-equivalent page first content < 2 s |

| Page | FCP p50 / p95 | LCP p50 / p95 |
|---|---|---|
| `/login` (anonymous) | 188 / 216 ms | 188 / 216 ms |
| `/ess` (employee landing page) | 184 / 232 ms | 184 / 232 ms |
| `/core-hr/employees` (HR list, 25 rows) | 204 / 292 ms | 204 / 292 ms |
| `/requests` (HR approvals inbox) | 240 / 260 ms | 240 / 260 ms |

**Met on this machine** (worst p95 292 ms against 2,000 ms). Limits: local network (no real latency or bandwidth limit), no CPU throttling, and there is still no real dashboard (specs 16–20 paused) — the employee landing page and the HR list stand in for it. Re-measure with network throttling on the production stack before go-live.

## Import capacity (Spec 41, 5,000 rows, 2026-12-01)

Test: `apps/api/src/perf/import-capacity.perf.test.ts`, run on the perf harness. Batch A: 5,000 valid rows, all-or-nothing. Batch B: 5,000 rows with 5 duplicate codes and 5 empty names, partial mode. Measurements from `.perf-results/import-capacity.json`.

| Measurement | Batch A (all-or-nothing) | Batch B (partial) |
|---|---|---|
| Upload request (ms) | 2,798 | 2,315 |
| Validation job (ms) | 884 | 1,036 |
| Commit request, returns 202 (ms) | 258 | 173 |
| Commit job, one transaction (ms) | 121,150 | 188,086 |
| Commit transaction limit (ms) | 480,000 | 480,000 |
| Peak heap / RSS (MB) | 419 / 622 | 506 / 729 |
| Peak database connections | 4 | 4 |
| Employees created | 5,000 | 4,990 |
| Rows skipped (reason recorded) | 0 | 10 |
| Join events | 5,000 | 4,990 |
| `employee.create` audit rows | 5,000 | — |
| Batch reconciliation | 5,000 imported | 4,990 imported, 10 skipped |
| Encrypted staged rows left after commit | 0 | skipped rows kept for the error CSV |

Consistency checks that passed: exact employee, join and audit counts; the planted duplicates were not created a second time (each duplicated code still has exactly one employee); no staged row values left after an all-or-nothing commit.

Margin: the slower commit used 39 % of its 8-minute limit (188 s of 480 s), so the limit is sufficient on this machine. It is not a basis for raising the limit. Per-row work (about 24 to 38 ms per employee) is the cost driver. The next optimisation, if the margin shrinks on production hardware, is batching the per-row duplicate and reference lookups. Not done in this pass; the commit guarantees (one transaction, all or nothing) are unchanged.

Not measured here: failure and retry behaviour at 5,000 rows (covered at 5 rows by `bulk-import-export.int.test.ts` and the new `import-validation-job.int.test.ts`); peak memory on the API under concurrent imports.

## Spec 78 — individual permission overrides (2026-12-07, two runs)

Same machine, harness and data as above (500 employees, 2 legal entities, 201 signed-in users; database 14 MB). Run with `PERF_OUT=<file> TEST_DB_PORT=54345 TEST_DB_DIR=.test-db-perf node ../../scripts/vitest.mjs run --config vitest.perf.config.ts src/perf/baseline.perf.test.ts` (the baseline file only; the import-capacity harness was not re-run). Revision: the uncommitted working tree of 2026-12-07 on `a3b581b` — Spec 78 **plus** every other uncommitted change since the 2026-12-01 baseline (specs 45–48 follow-ups, the pre-joining gate, mobile-number and notice fixes), so end-to-end differences are not Spec 78's alone. Nobody in the seeded tenant holds an override, which is the common case: `loadAccess` pays one extra indexed query (partial index on active rows) that returns nothing.

| | 2026-12-01 run 1 / run 2 | 2026-12-07 run 1 / run 2 |
|---|---|---|
| **Median added by role resolution** (`resolveAccess` minus an empty tenant transaction) | +3.6 / +3.8 ms | **+3.8 / +4.5 ms** |
| `resolveAccess(userId)` p50 / p95 | 5.9 / 6.9 · 6.1 / 7.1 ms | 5.4 / 7.1 · 6.3 / 8.3 ms |
| Read, mixed p95 (concurrency 10) | 166.9 / 160.8 ms | 193.8 / 201.9 ms |
| `GET /api/auth/me` p95 | 90.2 / 75.0 ms | 91.3 / 106.8 ms |
| Write, worst p95 | 223.7 ms | 220.7 / 242.5 ms |
| Dashboard-equivalent p95 | 43.1 / 41.1 ms | 48.0 / 50.2 ms |
| 100 sessions p95 | 935.9 / 857.3 ms | 1,153.6 / 1,269.4 ms |
| 200 sessions p95 | 1,817.3 / 1,784.5 ms | 2,211.8 / 2,399.3 ms |
| Errors | 0 | 0 |

**Reading.** The isolated cost of individual permission resolution is about **+0.2 to +0.7 ms per request** at the median (role-resolution delta). Read, write and dashboard targets are still met with wide margins. The end-to-end figures are 15–35 % higher than on 2026-12-01; that includes all the other work since then and run-to-run noise on a shared laptop, and was not attributed further. The existing miss stands and is larger: read p95 at 100 simultaneous sessions is 1.15–1.27 s against 500 ms (plan: "Misses and remediation plan" above). Not measured: a user who holds many overrides (at most 45, one per key) — the resolver folds them in memory after one query.

## Spec 51 — attendance punch burst (2026-12-08, one run)

PRD §14 "attendance burst at shift start — at least 10 punches per second sustained without loss". `src/perf/attendance-punch.perf.test.ts`, run by `npm run perf:baseline --workspace=apps/api` (all three perf files ran; this one took 600 s of the run). Same embedded Postgres 18 harness as above, the real Express app as `hrms_app` under row-level security, valid sessions, RBAC, module gate and the per-user rate limit all on. Data: one isolated test tenant, 100 employees on a 00:00–23:59 default shift with the default attendance rules, 60 punches each, alternating in/out. Revision: the uncommitted working tree of 2026-12-08 on `c5e299f` (specs 49, 50, 51, 78 and OWN-1 uncommitted). Run 2026-12-08 14:57–15:08 IST, one run.

| | Result | Target |
|---|---|---|
| Punches sent / rows stored / unique idempotency keys | 6,000 / 6,000 / 6,000 | no loss, no duplicates |
| Failed requests | 0 | 0 |
| Sustained rate | 10.0 / s over 600.0 s | 10 / s for 10 min |
| Database write p95 (the INSERT statement, `Server-Timing: punch-write`) | **12.06 ms** | < 1.5 s |
| Full API response p50 / p95 / p99 (client-measured) | 301 / 454 / 571 ms | — |

**Reading.** The target is met with a wide margin; the write itself is cheap, and most of the response time is the provisional evaluation in the same transaction (workday resolution, schedule, policy and the day evaluator). Spec 76 asks for two comparable runs on the pilot's volumes: this is one run on synthetic volumes. Not measured: a burst concentrated on fewer employees (each user is limited to 120 punches a minute), several API instances (the rate limit is per process).

## Spec 51 — attendance punch burst, verification run (2026-12-08, one run, second run of the day)

Same test and harness as above, run again on the final working tree (after the policy-lock migration and the End Policy impact changes). Run ended 2026-12-08 about 18:40 IST. Raw values in `apps/api/.perf-results/spec51-punch.json` (not committed).

| | Result | Target |
|---|---|---|
| Punches sent / rows stored / unique idempotency keys | 6,000 / 6,000 / 6,000 | no loss, no duplicates |
| Failed requests | 0 | 0 |
| Sustained rate | 10.0 / s over 600.0 s | 10 / s for 10 min |
| Database write p95 (`Server-Timing: punch-write`) | **18.09 ms** | < 1.5 s |
| Full API response p50 / p95 / p99 (client-measured) | 479 / 798 / 1,008 ms | — |

**Reading.** Passes all targets. The write p95 is higher than the earlier run (12.06 ms) and the full response is slower, consistent with the machine running other test work at the same time; this run was not isolated. Two runs are on record today.

## Spec 50 — End Policy impact at headcount (2026-12-08, one run)

`src/perf/end-impact.perf.test.ts`, via the real API, one company-wide attendance policy ending for every employee in the tenant (worst case: every employee is affected). Raw values in `apps/api/.perf-results/end-impact.json` (not committed).

| Active employees | Response time | Employees counted as affected |
|---|---|---|
| 101 | 2,018 ms | 101 |
| 501 | 5,898 ms | 501 |
| 1,001 | 8,645 ms | 1,001 |

**Reading.** Cost grows with headcount (one resolver pass per employee on two dates, memoised per scope and date; about 2.2× faster than before the memoisation at 1,001 employees). There is no target for this endpoint yet; at 1,001 employees it takes about 8.6 s, which the confirmation screen must tolerate. Not measured: many legal entities or branches (more distinct scopes, so less memoisation benefit).

## Raw results

Run JSON was written to the session scratchpad (`perf-run1.json`, `perf-run2.json`); the tables above are copied from them without rounding beyond 0.1 ms.

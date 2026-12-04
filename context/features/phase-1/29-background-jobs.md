# Background Jobs — Queue, Worker, Schedules, Dead-Letter

## Overview

The PRD assumes a database-backed queue with idempotent jobs from the first release (§14: "Database-backed queue with idempotent jobs first"): notification delivery, SLA escalation, document expiry scans, effective-dated changes and imports all run outside the request. This spec builds the runner; handlers arrive with the specs that need them.

**Implements:** AU-14 (integration retry and dead-letter), AU-04 (platform for it), §12 failure-handling rules, §14 "Background work" and "Consistency" (transactional enqueue).
**Depends on:** 23, 28

## Requirements

### Schema (migration `jobs`)

- `Job { id, tenantId?, type, payload Json, status queued|running|succeeded|failed|dead, runAt, attempts, maxAttempts (default 5), lockedAt?, lockedBy?, lastError?, idempotencyKey? unique, createdAt, finishedAt? }` indexed `(status, runAt)`.
- `JobSchedule { id, tenantId?, type, cron, timezone, lastRunAt?, enabled }` for recurring work (daily scans, retention, quarterly access-review reminder from spec 26).
- RLS: tenant jobs carry `tenantId`; platform jobs (`tenantId IS NULL`) are visible only to `hrms_platform`.

### Enqueue

- `enqueue(tx, { type, payload, tenantId, runAt?, idempotencyKey? })` takes the **caller's transaction client** — the job exists if and only if the change commits (transactional enqueue, same discipline as `writeAudit`). A duplicate `idempotencyKey` is a silent no-op returning the existing job.

### Worker

- Entry point `apps/api/src/worker.ts` (own process; `npm run worker`; `npm run dev` starts it too). Also runnable in-process behind `RUN_WORKER_IN_API=true` for small deployments.
- Claims with `SELECT … FOR UPDATE SKIP LOCKED` so several workers never double-run a job; a stale `lockedAt` (crashed worker) is reclaimed after a timeout.
- The worker itself connects as `hrms_platform` (it must claim jobs across tenants), but a tenant job's handler runs **inside that tenant's context** (`runWithTenantContext` + the spec-23 `set_config`, through `tenantPrisma`), so it cannot touch another tenant's rows. Request context `source = job` for audit.
- **Retry with exponential backoff** (e.g. 1, 5, 25, 125 min, jittered). After `maxAttempts` the job becomes `dead` and stays visible (PRD: "visible dead-letter list with replay"). Handlers must be idempotent; the registry requires a declared `idempotent: true`.
- Handler registry: `registerJob(type, { schema (Zod), handler, maxAttempts?, timeoutMs })`. Payloads are validated on enqueue and again on run. Unknown type → dead with a clear error.
- Scheduler tick (every minute, leader-safe through the same locking) turns due `JobSchedule` rows into jobs with an idempotency key `type:YYYY-MM-DDTHH:mm` so a double tick never double-enqueues.

### Visibility

- Platform console `/admin/jobs` (`withPlatformAdmin`): counts by status/type, a dead-letter list (type, tenant name only, attempts, last error without payload contents), **Replay** (re-queues; audited `job.replay`) and **Discard** (audited). Tenant admins see failures of their own integrations through notification NT-24 (spec 30), not this page.
- Health: `GET /health` stays; add `/health/worker` reporting last tick/queue depth for monitoring.

### Initial handlers

- No placeholder handlers ship as fake features. The only handler registered in this spec is the one the test suite uses; real ones land with their specs (notification email 30, field re-encryption 27, document expiry 36, effective-dated events 35, SLA escalation 38, imports 41).

## Notes

- Throughput target (PRD §14): absorb a shift-start burst later via attendance specs; this queue is for work items, not for punch ingestion.
- Revisit "message broker" only when fan-out outgrows the table (PRD "Revisit when").
- Time: `runAt` is UTC; schedules specify an IANA zone and use the spec-6 date utilities.

## Testing

1. Enqueue inside a transaction that rolls back → no job exists; committed → exactly one
2. Same idempotency key twice → one job
3. Two workers started against one queue process each job once (concurrency test with 200 jobs)
4. A handler that throws is retried with growing delay; after `maxAttempts` it is `dead`
5. Kill the worker mid-job (simulate) → job reclaimed after the lock timeout, handler runs again and is idempotent
6. A tenant job querying another tenant's data through `tenantPrisma` finds nothing
7. Schedule tick twice in one minute → one job
8. Replay of a dead job re-queues it and writes an audit row; tenant admins cannot reach `/admin/jobs`
9. Invalid payload rejected at enqueue; unknown type dies with a readable error
10. `npm run test`, `test:integration`, `lint`, `build` pass

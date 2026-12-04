-- Spec 29 — background jobs: the database-backed queue and its schedules (AU-14, AU-04; PRD §14).
-- Generated DDL (prisma migrate diff), then hand-edited for the grants and row-level security at the end.
--
-- WHO MAY TOUCH WHAT:
--   "Job"          hrms_app can SELECT and INSERT its own tenant's rows (a tenant request enqueues work in its
--                  own transaction) and nothing else: only the worker, as hrms_platform, claims, retries, finishes,
--                  replays or discards a job. A platform job ("tenantId" IS NULL) never equals app.tenant_id, so
--                  it is invisible to hrms_app and cannot be inserted by it.
--   "JobSchedule"  hrms_app can read its own tenant's schedules; only hrms_platform writes them.
-- Row-level security is enabled and forced on both, like every other table with a "tenantId" (spec 23).
--
-- ROLL-BACK (additive; queued work is lost):
--   DROP TABLE "WorkerHeartbeat"; DROP TABLE "JobSchedule"; DROP TABLE "Job"; DROP TYPE "JobStatus";

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('queued', 'running', 'succeeded', 'failed', 'dead');

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'queued',
    "runAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "lockedAt" TIMESTAMP(3),
    "lockedBy" TEXT,
    "lastError" TEXT,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobSchedule" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT,
    "type" TEXT NOT NULL,
    "cron" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "lastRunAt" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkerHeartbeat" (
    "workerId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "lastTickAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkerHeartbeat_pkey" PRIMARY KEY ("workerId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Job_idempotencyKey_key" ON "Job"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Job_status_runAt_idx" ON "Job"("status", "runAt");

-- CreateIndex
CREATE INDEX "Job_tenantId_idx" ON "Job"("tenantId");

-- CreateIndex
CREATE INDEX "JobSchedule_tenantId_idx" ON "JobSchedule"("tenantId");

-- CreateIndex
CREATE INDEX "JobSchedule_enabled_idx" ON "JobSchedule"("enabled");

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JobSchedule" ADD CONSTRAINT "JobSchedule_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── Grants ─────────────

GRANT SELECT, INSERT ON "Job" TO hrms_app;
GRANT SELECT ON "JobSchedule" TO hrms_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "Job", "JobSchedule", "WorkerHeartbeat" TO hrms_platform;
-- "WorkerHeartbeat" has no "tenantId" and hrms_app holds nothing on it: it describes the worker process, not a tenant.

-- ───────────── Row-level security ─────────────

ALTER TABLE "Job" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Job" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_select ON "Job";
DROP POLICY IF EXISTS tenant_isolation_insert ON "Job";
CREATE POLICY tenant_isolation_select ON "Job" FOR SELECT TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));
CREATE POLICY tenant_isolation_insert ON "Job" FOR INSERT TO hrms_app
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

ALTER TABLE "JobSchedule" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "JobSchedule" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "JobSchedule";
CREATE POLICY tenant_isolation ON "JobSchedule" FOR SELECT TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

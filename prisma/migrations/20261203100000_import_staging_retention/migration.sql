-- Spec 42 Phase 1 retention: encrypted import staging is purged on a clock, not kept indefinitely.
-- Additive only: a new column, backfilled from the timestamps that already exist, an index, and one daily
-- JobSchedule row per tenant (the same pattern as 20261103120000_approval_delegation_sla). No row is deleted here
-- and no grant or row-level-security policy changes.
--
-- `stateChangedAt` is the clock for uploaded, validated and failed batches (30 days). Committed batches use
-- `committedAt` (7 days, skipped rows only); successfully imported and cancelled rows are erased at the transition
-- itself, as before.
--
-- Backfill rules:
--   validated  -> validatedAt (the last transition the database recorded)
--   committed  -> committedAt
--   cancelled  -> cancelledAt
--   failed     -> now(). The time a failed batch entered `failed` was never recorded, so the 30 days start at
--                 this migration. That keeps old failed batches for up to 30 more days; it never removes them early.
--   other      -> createdAt (uploaded, validating, committing)
--
-- Rollback (only if no code depends on the column):
--   DELETE FROM "JobSchedule" WHERE "type" = 'core-hr.import.staging-purge';
--   DROP INDEX "ImportBatch_tenantId_status_stateChangedAt_idx";
--   ALTER TABLE "ImportBatch" DROP COLUMN "stateChangedAt";

ALTER TABLE "ImportBatch" ADD COLUMN "stateChangedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "ImportBatch" SET "stateChangedAt" = CASE
  WHEN "status" = 'validated' THEN COALESCE("validatedAt", "createdAt")
  WHEN "status" = 'committed' THEN COALESCE("committedAt", "createdAt")
  WHEN "status" = 'cancelled' THEN COALESCE("cancelledAt", "createdAt")
  WHEN "status" = 'failed' THEN CURRENT_TIMESTAMP
  ELSE "createdAt"
END;

CREATE INDEX "ImportBatch_tenantId_status_stateChangedAt_idx" ON "ImportBatch"("tenantId", "status", "stateChangedAt");

-- Daily at 00:20 in each tenant's time zone (after the 00:05-00:15 schedules that run before it).
INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'core-hr.import.staging-purge', '20 0 * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t
WHERE NOT EXISTS (
  SELECT 1 FROM "JobSchedule" s WHERE s."tenantId" = t."id" AND s."type" = 'core-hr.import.staging-purge'
);

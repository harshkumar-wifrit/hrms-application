-- Spec 38 — approval delegation, SLA timers and escalation (APR-003, APR-004, AU-04, NT-02, NT-03; PRD §6.2, §7 rule 4).
-- Generated DDL (prisma migrate dev --create-only), then hand-edited for what Prisma cannot express:
--   1. CHECK constraints: a delegation runs forward and between two different people, names a permission only when it
--      is a permission delegation, and always carries a reason; a tenant's maximum delegation length is 1–365 days;
--   2. a trigger for the runtime roles (hrms_app, hrms_platform), in the shape of spec 37's approval_step_guard: a
--      delegation's parties, dates, kind and reason never change, and only an `active` one can end or be revoked —
--      the schema owner stays free for maintenance and the integration harness's cleanup;
--   3. table grants and row-level security in the shape spec 23 gave the other tenant tables. No runtime role may
--      DELETE a delegation (it is part of the audit trail);
--   4. the two per-tenant schedules (spec 29): the SLA scan every five minutes, and the end-of-delegation sweep at
--      00:10 each day on the tenant's own clock — one row per existing tenant; new tenants get theirs at creation.
--
-- ROLL-BACK (additive; nothing existing is changed):
--   DELETE FROM "JobSchedule" WHERE "type" IN ('approvals.sla-scan', 'approvals.delegation-end');
--   DROP TABLE "Delegation";
--   DROP TYPE "DelegationStatus", "DelegationKind";
--   ALTER TABLE "ApprovalStep" DROP COLUMN "reminded50At", DROP COLUMN "reminded90At";
--   ALTER TABLE "Tenant" DROP COLUMN "maxDelegationDays";

-- CreateEnum
CREATE TYPE "DelegationKind" AS ENUM ('approvals', 'permission');

-- CreateEnum
CREATE TYPE "DelegationStatus" AS ENUM ('active', 'ended', 'revoked');

-- AlterTable
ALTER TABLE "ApprovalStep" ADD COLUMN     "reminded50At" TIMESTAMP(3),
ADD COLUMN     "reminded90At" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "maxDelegationDays" INTEGER NOT NULL DEFAULT 30;

-- CreateTable
CREATE TABLE "Delegation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "delegatorUserId" TEXT NOT NULL,
    "delegateUserId" TEXT NOT NULL,
    "kind" "DelegationKind" NOT NULL DEFAULT 'approvals',
    "permission" TEXT,
    "fromDate" DATE NOT NULL,
    "toDate" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "DelegationStatus" NOT NULL DEFAULT 'active',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endedBy" TEXT,
    "endReason" TEXT,

    CONSTRAINT "Delegation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Delegation_tenantId_delegateUserId_status_idx" ON "Delegation"("tenantId", "delegateUserId", "status");

-- CreateIndex
CREATE INDEX "Delegation_tenantId_delegatorUserId_status_idx" ON "Delegation"("tenantId", "delegatorUserId", "status");

-- AddForeignKey
ALTER TABLE "Delegation" ADD CONSTRAINT "Delegation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delegation" ADD CONSTRAINT "Delegation_delegatorUserId_fkey" FOREIGN KEY ("delegatorUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delegation" ADD CONSTRAINT "Delegation_delegateUserId_fkey" FOREIGN KEY ("delegateUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Hand-written: constraints ─────────────
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_maxDelegationDays_range" CHECK ("maxDelegationDays" BETWEEN 1 AND 365);

ALTER TABLE "Delegation" ADD CONSTRAINT "Delegation_dates_check" CHECK ("fromDate" <= "toDate");
ALTER TABLE "Delegation" ADD CONSTRAINT "Delegation_parties_check" CHECK ("delegatorUserId" <> "delegateUserId");
ALTER TABLE "Delegation" ADD CONSTRAINT "Delegation_permission_check"
  CHECK (("kind" = 'permission') = ("permission" IS NOT NULL));
ALTER TABLE "Delegation" ADD CONSTRAINT "Delegation_reason_check" CHECK (length(btrim("reason")) > 0);
-- An ended or revoked delegation says when; an active one does not.
ALTER TABLE "Delegation" ADD CONSTRAINT "Delegation_end_check"
  CHECK (("status" = 'active') = ("endedAt" IS NULL));

-- ───────────── Hand-written: a delegation is only ever ended ─────────────
CREATE OR REPLACE FUNCTION delegation_guard() RETURNS trigger AS $$
BEGIN
  IF current_user NOT IN ('hrms_app', 'hrms_platform') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF OLD."status" <> 'active' THEN
    RAISE EXCEPTION 'Delegation_immutable: an ended or revoked delegation cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
     OR NEW."delegatorUserId" IS DISTINCT FROM OLD."delegatorUserId"
     OR NEW."delegateUserId" IS DISTINCT FROM OLD."delegateUserId"
     OR NEW."kind" IS DISTINCT FROM OLD."kind"
     OR NEW."permission" IS DISTINCT FROM OLD."permission"
     OR NEW."fromDate" IS DISTINCT FROM OLD."fromDate"
     OR NEW."toDate" IS DISTINCT FROM OLD."toDate"
     OR NEW."reason" IS DISTINCT FROM OLD."reason"
     OR NEW."createdBy" IS DISTINCT FROM OLD."createdBy"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'Delegation_immutable: a delegation''s parties, dates and reason cannot be changed; revoke it and create another'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS delegation_guard ON "Delegation";
CREATE TRIGGER delegation_guard
  BEFORE UPDATE ON "Delegation"
  FOR EACH ROW EXECUTE FUNCTION delegation_guard();

-- ───────────── Hand-written: grants and row-level security (spec 23) ─────────────
GRANT SELECT, INSERT, UPDATE ON "Delegation" TO hrms_app, hrms_platform;

ALTER TABLE "Delegation" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Delegation" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Delegation";
CREATE POLICY tenant_isolation ON "Delegation" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

-- ───────────── Hand-written: the per-tenant schedules (spec 29) ─────────────
INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'approvals.sla-scan', '*/5 * * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t
WHERE NOT EXISTS (
  SELECT 1 FROM "JobSchedule" s WHERE s."tenantId" = t."id" AND s."type" = 'approvals.sla-scan'
);

INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'approvals.delegation-end', '10 0 * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t
WHERE NOT EXISTS (
  SELECT 1 FROM "JobSchedule" s WHERE s."tenantId" = t."id" AND s."type" = 'approvals.delegation-end'
);

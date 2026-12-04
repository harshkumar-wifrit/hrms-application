-- Spec 37 — the approval engine's core: chains, requests, steps (APR-001, APR-002, APR-005, APR-006; PRD §6.2).
-- Generated DDL (prisma migrate diff), then hand-edited for what Prisma cannot express:
--   1. CHECK constraints that keep a row's numbers and its closed state consistent;
--   2. at most one OPEN request (pending or sent back) per (sourceType, sourceId), and one draft per request type,
--      as partial unique indexes;
--   3. triggers for the runtime roles (hrms_app, hrms_platform), in the shape of spec 33's policy_version_guard — the
--      schema owner stays free for maintenance and the integration harness's cleanup:
--        - a published chain version is never edited; it may only be retired;
--        - a closed request is never changed (APR-006: history is immutable once closed);
--        - a decided step is never changed, and no step of a closed request is changed;
--   4. table grants and row-level security in the shape spec 23 gave the other tenant tables. No runtime role may
--      DELETE a request or a step (history), and a chain may only be deleted while it is a draft (the trigger).
-- The `approval:act` / `approval:configure` grants already exist (spec 25); nothing is back-filled.
--
-- ROLL-BACK (additive; nothing existing is changed):
--   DROP TABLE "ApprovalStep", "ApprovalRequest", "ApprovalChain";
--   DROP FUNCTION approval_chain_guard(), approval_request_guard(), approval_step_guard();
--   DROP TYPE "ApprovalStepStatus", "ApprovalRequestStatus", "ApprovalChainStatus";
--   ALTER TABLE "Department" DROP COLUMN "headEmployeeId";

-- CreateEnum
CREATE TYPE "ApprovalChainStatus" AS ENUM ('draft', 'active', 'retired');

-- CreateEnum
CREATE TYPE "ApprovalRequestStatus" AS ENUM ('pending', 'approved', 'rejected', 'sent_back', 'withdrawn', 'cancelled');

-- CreateEnum
CREATE TYPE "ApprovalStepStatus" AS ENUM ('waiting', 'pending', 'approved', 'rejected', 'sent_back', 'skipped', 'escalated', 'cancelled');

-- AlterTable
ALTER TABLE "Department" ADD COLUMN     "headEmployeeId" TEXT;

-- CreateTable
CREATE TABLE "ApprovalChain" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestType" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "steps" JSONB NOT NULL,
    "status" "ApprovalChainStatus" NOT NULL DEFAULT 'draft',
    "effectiveFrom" DATE NOT NULL,
    "changeReason" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovalChain_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalRequest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestType" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "requesterEmployeeId" TEXT NOT NULL,
    "requesterUserId" TEXT NOT NULL,
    "status" "ApprovalRequestStatus" NOT NULL DEFAULT 'pending',
    "currentStep" INTEGER NOT NULL DEFAULT 0,
    "round" INTEGER NOT NULL DEFAULT 1,
    "chainId" TEXT NOT NULL,
    "chainVersion" INTEGER NOT NULL,
    "chainSnapshot" JSONB NOT NULL,
    "payload" JSONB NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApprovalRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalStep" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "round" INTEGER NOT NULL,
    "index" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "resolvedApproverEmployeeId" TEXT,
    "resolvedApproverUserId" TEXT,
    "status" "ApprovalStepStatus" NOT NULL,
    "actedByUserId" TEXT,
    "actedAt" TIMESTAMP(3),
    "comment" TEXT,
    "note" TEXT,
    "activatedAt" TIMESTAMP(3),
    "dueAt" TIMESTAMP(3),
    "delegatedFromUserId" TEXT,
    "escalatedFromStepId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApprovalStep_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ApprovalChain_tenantId_requestType_status_idx" ON "ApprovalChain"("tenantId", "requestType", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalChain_tenantId_requestType_version_key" ON "ApprovalChain"("tenantId", "requestType", "version");

-- CreateIndex
CREATE INDEX "ApprovalRequest_tenantId_requesterUserId_status_idx" ON "ApprovalRequest"("tenantId", "requesterUserId", "status");

-- CreateIndex
CREATE INDEX "ApprovalRequest_tenantId_sourceType_sourceId_idx" ON "ApprovalRequest"("tenantId", "sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "ApprovalRequest_requesterEmployeeId_idx" ON "ApprovalRequest"("requesterEmployeeId");

-- CreateIndex
CREATE INDEX "ApprovalRequest_chainId_idx" ON "ApprovalRequest"("chainId");

-- CreateIndex
CREATE INDEX "ApprovalStep_tenantId_resolvedApproverUserId_status_created_idx" ON "ApprovalStep"("tenantId", "resolvedApproverUserId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "ApprovalStep_requestId_idx" ON "ApprovalStep"("requestId");

-- CreateIndex
CREATE INDEX "ApprovalStep_tenantId_resolvedApproverEmployeeId_status_idx" ON "ApprovalStep"("tenantId", "resolvedApproverEmployeeId", "status");

-- CreateIndex
CREATE INDEX "Department_headEmployeeId_idx" ON "Department"("headEmployeeId");

-- AddForeignKey
ALTER TABLE "Department" ADD CONSTRAINT "Department_headEmployeeId_fkey" FOREIGN KEY ("headEmployeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalChain" ADD CONSTRAINT "ApprovalChain_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_requesterEmployeeId_fkey" FOREIGN KEY ("requesterEmployeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_chainId_fkey" FOREIGN KEY ("chainId") REFERENCES "ApprovalChain"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalStep" ADD CONSTRAINT "ApprovalStep_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalStep" ADD CONSTRAINT "ApprovalStep_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ───────────── Rows that agree with themselves ─────────────
ALTER TABLE "ApprovalChain" ADD CONSTRAINT "ApprovalChain_version_check" CHECK ("version" >= 1);
ALTER TABLE "ApprovalChain" ADD CONSTRAINT "ApprovalChain_steps_check" CHECK (jsonb_typeof("steps") = 'array');

ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_round_check" CHECK ("round" >= 1 AND "currentStep" >= 0);
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_payload_check" CHECK (jsonb_typeof("payload") = 'object');
-- Pending and sent back are open; every other status is a final one, and only a final one has a close time.
ALTER TABLE "ApprovalRequest" ADD CONSTRAINT "ApprovalRequest_closed_check"
  CHECK (("status" IN ('pending', 'sent_back')) = ("closedAt" IS NULL));

ALTER TABLE "ApprovalStep" ADD CONSTRAINT "ApprovalStep_numbers_check" CHECK ("round" >= 1 AND "index" >= 0);
-- A step someone must decide names who.
ALTER TABLE "ApprovalStep" ADD CONSTRAINT "ApprovalStep_approver_check"
  CHECK ("status" NOT IN ('waiting', 'pending', 'approved', 'rejected', 'sent_back') OR "resolvedApproverUserId" IS NOT NULL);
-- A decision names who made it and when.
ALTER TABLE "ApprovalStep" ADD CONSTRAINT "ApprovalStep_decision_check"
  CHECK ("status" NOT IN ('approved', 'rejected', 'sent_back') OR ("actedByUserId" IS NOT NULL AND "actedAt" IS NOT NULL));
-- APR-005: a rejection carries its reason.
ALTER TABLE "ApprovalStep" ADD CONSTRAINT "ApprovalStep_reject_comment_check"
  CHECK ("status" <> 'rejected' OR length(btrim(coalesce("comment", ''))) > 0);

-- ───────────── One open request per source record, one draft per request type ─────────────
CREATE UNIQUE INDEX "ApprovalRequest_one_open_per_source"
  ON "ApprovalRequest"("tenantId", "sourceType", "sourceId") WHERE "closedAt" IS NULL;

CREATE UNIQUE INDEX "ApprovalChain_one_draft_per_type"
  ON "ApprovalChain"("tenantId", "requestType") WHERE "status" = 'draft';

-- ───────────── A published chain is never edited ─────────────
-- For the runtime roles: a version is inserted as a draft or published directly; a draft may be edited, published or
-- discarded; a published version may only be retired, and a retired one never changes again.
CREATE OR REPLACE FUNCTION approval_chain_guard() RETURNS trigger AS $$
BEGIN
  IF current_user NOT IN ('hrms_app', 'hrms_platform') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" = 'retired' THEN
      RAISE EXCEPTION 'An approval chain version is created as a draft or published, not retired';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'draft' THEN
      RAISE EXCEPTION 'A published approval chain version cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;

  -- UPDATE
  IF OLD."status" = 'draft' THEN
    RETURN NEW;
  END IF;
  IF OLD."status" = 'retired' OR NEW."status" <> 'retired'
     OR NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
     OR NEW."requestType" IS DISTINCT FROM OLD."requestType"
     OR NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."steps" IS DISTINCT FROM OLD."steps"
     OR NEW."effectiveFrom" IS DISTINCT FROM OLD."effectiveFrom"
     OR NEW."changeReason" IS DISTINCT FROM OLD."changeReason"
     OR NEW."createdBy" IS DISTINCT FROM OLD."createdBy"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" THEN
    RAISE EXCEPTION 'A published approval chain version cannot be edited; publish a new version instead';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS approval_chain_guard ON "ApprovalChain";
CREATE TRIGGER approval_chain_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "ApprovalChain"
  FOR EACH ROW EXECUTE FUNCTION approval_chain_guard();

-- ───────────── History is immutable once closed (APR-006) ─────────────
-- A closed request never changes. The engine always settles the steps first and closes the request last, in one
-- transaction, so it never needs to touch a closed request.
CREATE OR REPLACE FUNCTION approval_request_guard() RETURNS trigger AS $$
BEGIN
  IF current_user NOT IN ('hrms_app', 'hrms_platform') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF OLD."closedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'ApprovalRequest_immutable: a closed approval request cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS approval_request_guard ON "ApprovalRequest";
CREATE TRIGGER approval_request_guard
  BEFORE UPDATE OR DELETE ON "ApprovalRequest"
  FOR EACH ROW EXECUTE FUNCTION approval_request_guard();

-- Only a step nobody has decided yet (waiting or pending) may change, and only while its request is open. The request
-- is read as the caller sees it (row-level security applies), which is the same request the step's own row is under.
CREATE OR REPLACE FUNCTION approval_step_guard() RETURNS trigger AS $$
BEGIN
  IF current_user NOT IN ('hrms_app', 'hrms_platform') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF OLD."status" NOT IN ('waiting', 'pending') THEN
    RAISE EXCEPTION 'ApprovalStep_immutable: a decided approval step cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT 1 FROM "ApprovalRequest" r WHERE r."id" = OLD."requestId" AND r."closedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'ApprovalStep_immutable: a step of a closed approval request cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND (
       NEW."id" IS DISTINCT FROM OLD."id"
       OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
       OR NEW."requestId" IS DISTINCT FROM OLD."requestId"
       OR NEW."round" IS DISTINCT FROM OLD."round"
       OR NEW."index" IS DISTINCT FROM OLD."index"
       OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt") THEN
    RAISE EXCEPTION 'ApprovalStep_immutable: a step''s place in its request cannot be changed'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS approval_step_guard ON "ApprovalStep";
CREATE TRIGGER approval_step_guard
  BEFORE UPDATE OR DELETE ON "ApprovalStep"
  FOR EACH ROW EXECUTE FUNCTION approval_step_guard();

-- ───────────── Grants and row-level security (spec 23) ─────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON "ApprovalChain" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT, UPDATE ON "ApprovalRequest" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT, UPDATE ON "ApprovalStep" TO hrms_app, hrms_platform;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ApprovalChain', 'ApprovalRequest', 'ApprovalStep'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL TO hrms_app '
      || 'USING ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), '''')) '
      || 'WITH CHECK ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      t
    );
  END LOOP;
END
$$;

-- Feature 47 — department-specific resignation approval chains.
--
-- Additive. Every existing chain keeps `departmentId` NULL and stays the tenant's company default; no chain is
-- copied, deleted or recreated. A department override is an ApprovalChain row with that department's id, its own
-- version numbers and its own draft. A department version with an empty `steps` array means "use the company default
-- from this date" (an audited, versioned way back to inheritance — history is never deleted).
--
-- Rollback (manual, only while no department-scoped row exists):
--   DROP INDEX "ApprovalChain_one_draft_per_scope";
--   CREATE UNIQUE INDEX "ApprovalChain_one_draft_per_type" ON "ApprovalChain"("tenantId", "requestType") WHERE "status" = 'draft';
--   DROP INDEX "ApprovalChain_tenantId_requestType_departmentId_version_key";
--   CREATE UNIQUE INDEX "ApprovalChain_tenantId_requestType_version_key" ON "ApprovalChain"("tenantId", "requestType", "version");
--   DROP INDEX "ApprovalChain_tenantId_requestType_departmentId_status_idx";
--   CREATE INDEX "ApprovalChain_tenantId_requestType_status_idx" ON "ApprovalChain"("tenantId", "requestType", "status");
--   ALTER TABLE "ApprovalChain" DROP CONSTRAINT "ApprovalChain_department_scope_check", DROP CONSTRAINT "ApprovalChain_steps_scope_check",
--     DROP CONSTRAINT "ApprovalChain_tenantId_departmentId_fkey", DROP COLUMN "departmentId";
--   DROP INDEX "Department_tenantId_id_key";
--   and re-run the approval_chain_guard() body from 20261031100000_approvals.

-- ───────────── Column and same-tenant foreign key ─────────────
ALTER TABLE "ApprovalChain" ADD COLUMN "departmentId" TEXT;

-- (tenantId, id) is trivially unique; it exists so a chain can only name a department of its own tenant.
CREATE UNIQUE INDEX "Department_tenantId_id_key" ON "Department"("tenantId", "id");

ALTER TABLE "ApprovalChain" ADD CONSTRAINT "ApprovalChain_tenantId_departmentId_fkey"
  FOREIGN KEY ("tenantId", "departmentId") REFERENCES "Department"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Uniqueness per scope ─────────────
-- NULLS NOT DISTINCT (Postgres 15+): the company default (NULL department) is one scope, not "every row distinct".
DROP INDEX "ApprovalChain_tenantId_requestType_version_key";
CREATE UNIQUE INDEX "ApprovalChain_tenantId_requestType_departmentId_version_key"
  ON "ApprovalChain"("tenantId", "requestType", "departmentId", "version") NULLS NOT DISTINCT;

DROP INDEX "ApprovalChain_one_draft_per_type";
CREATE UNIQUE INDEX "ApprovalChain_one_draft_per_scope"
  ON "ApprovalChain"("tenantId", "requestType", "departmentId") NULLS NOT DISTINCT WHERE "status" = 'draft';

DROP INDEX "ApprovalChain_tenantId_requestType_status_idx";
CREATE INDEX "ApprovalChain_tenantId_requestType_departmentId_status_idx"
  ON "ApprovalChain"("tenantId", "requestType", "departmentId", "status");

-- ───────────── Department scope is resignation-only; only a department version may be empty ─────────────
ALTER TABLE "ApprovalChain" ADD CONSTRAINT "ApprovalChain_department_scope_check"
  CHECK ("departmentId" IS NULL OR "requestType" = 'resignation');
ALTER TABLE "ApprovalChain" ADD CONSTRAINT "ApprovalChain_steps_scope_check"
  CHECK (jsonb_array_length("steps") > 0 OR "departmentId" IS NOT NULL);

-- ───────────── A published chain is never edited — its scope included ─────────────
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
    IF NEW."departmentId" IS DISTINCT FROM OLD."departmentId" THEN
      RAISE EXCEPTION 'A draft belongs to one scope; save a new draft for another department';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'retired' OR NEW."status" <> 'retired'
     OR NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
     OR NEW."requestType" IS DISTINCT FROM OLD."requestType"
     OR NEW."departmentId" IS DISTINCT FROM OLD."departmentId"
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

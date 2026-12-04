-- Spec 33 — versioned, effective-dated policy configuration (PLT-007, HRO-002, AC-03).
-- Generated DDL (prisma migrate diff), then hand-edited for what Prisma cannot express:
--   1. CHECK constraints that make a row's status, dates and scope agree with each other;
--   2. one draft per (type, scope), as a partial unique index;
--   3. NO OVERLAPPING PUBLISHED RANGES per (tenant, type, scope), as a GiST exclusion constraint — the database, not
--      the service, is what makes "two versions in force on one day" impossible (it needs btree_gist for the
--      text equality parts);
--   4. a trigger that stops the runtime roles from changing or deleting a published version: a version is never
--      edited in place, only closed by its successor (`effectiveTo` + `superseded`). Unlike the ledger triggers of
--      spec 28, which bind every role, this one binds only the application's roles: the schema owner stays free to do
--      maintenance, and the integration harness's cleanup keeps working;
--   5. table grants for the two runtime roles and row-level security, in the shape spec 23 gave the other tenant tables;
--   6. the new `policy:configure` permission, copied into tenants that already exist (Super Admin and HR Admin, as the
--      templates in apps/api/src/lib/access/role-templates.ts now say), only where missing so a tenant's own edits survive.
--
-- ROLL-BACK (additive; nothing existing is changed):
--   DELETE FROM "RoleGrant" WHERE "permission" = 'policy:configure';
--   DROP TABLE "PeriodLock", "PolicyVersion";  DROP FUNCTION policy_version_guard();
--   DROP TYPE "PeriodLockKind", "PolicyVersionStatus", "PolicyScopeType";  (btree_gist is left installed.)

CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateEnum
CREATE TYPE "PolicyScopeType" AS ENUM ('none', 'entity', 'branch', 'group');

-- CreateEnum
CREATE TYPE "PolicyVersionStatus" AS ENUM ('draft', 'active', 'superseded');

-- CreateEnum
CREATE TYPE "PeriodLockKind" AS ENUM ('attendance', 'payroll');

-- CreateTable
CREATE TABLE "PolicyVersion" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "policyType" TEXT NOT NULL,
    "scopeType" "PolicyScopeType" NOT NULL DEFAULT 'none',
    "scopeId" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "effectiveTo" DATE,
    "config" JSONB NOT NULL,
    "status" "PolicyVersionStatus" NOT NULL DEFAULT 'draft',
    "changeReason" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "approvedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolicyVersion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PolicyVersion_version_check" CHECK ("version" >= 1),
    CONSTRAINT "PolicyVersion_range_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom"),
    -- Only a version closed by a successor has an end date.
    CONSTRAINT "PolicyVersion_closed_check" CHECK (("status" = 'superseded') = ("effectiveTo" IS NOT NULL)),
    -- A tenant-wide version names no target; every other scope names one.
    CONSTRAINT "PolicyVersion_scope_check" CHECK (("scopeType" = 'none') = ("scopeId" = ''))
);

-- CreateTable
CREATE TABLE "PeriodLock" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "legalEntityId" TEXT,
    "kind" "PeriodLockKind" NOT NULL,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "lockedBy" TEXT NOT NULL,
    "lockedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reopenedAt" TIMESTAMP(3),
    "reopenReason" TEXT,

    CONSTRAINT "PeriodLock_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PeriodLock_range_check" CHECK ("periodEnd" >= "periodStart")
);

-- CreateIndex
CREATE INDEX "PolicyVersion_tenantId_policyType_idx" ON "PolicyVersion"("tenantId", "policyType");

-- CreateIndex
CREATE UNIQUE INDEX "PolicyVersion_tenantId_policyType_scopeType_scopeId_version_key" ON "PolicyVersion"("tenantId", "policyType", "scopeType", "scopeId", "version");

-- CreateIndex
CREATE INDEX "PeriodLock_tenantId_kind_periodEnd_idx" ON "PeriodLock"("tenantId", "kind", "periodEnd");

-- AddForeignKey
ALTER TABLE "PolicyVersion" ADD CONSTRAINT "PolicyVersion_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodLock" ADD CONSTRAINT "PeriodLock_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodLock" ADD CONSTRAINT "PeriodLock_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One draft at a time per (type, scope): the draft is the proposed next version, and its number is reserved at creation.
CREATE UNIQUE INDEX "PolicyVersion_one_draft_per_scope"
  ON "PolicyVersion"("tenantId", "policyType", "scopeType", "scopeId") WHERE "status" = 'draft';

-- No two published versions of one scope in force on the same day (PLT-007). Drafts have no authority, so they are
-- not part of the rule. An open-ended version (effectiveTo NULL) has an unbounded range.
ALTER TABLE "PolicyVersion" ADD CONSTRAINT "PolicyVersion_no_overlap" EXCLUDE USING gist (
  "tenantId" WITH =,
  "policyType" WITH =,
  "scopeType" WITH =,
  "scopeId" WITH =,
  daterange("effectiveFrom", "effectiveTo", '[]') WITH &&
) WHERE ("status" <> 'draft');

-- ───────────── A published version is never edited in place ─────────────
-- For the runtime roles only. What the application may do to a row:
--   INSERT  a draft (never a published row);
--   UPDATE  a draft freely, except to publish it (draft → active) — or close the latest published version
--           (active → superseded together with its effectiveTo). Nothing else about a published row may change;
--   DELETE  a draft (discard). A published version is never deleted.
CREATE OR REPLACE FUNCTION policy_version_guard() RETURNS trigger AS $$
BEGIN
  IF current_user NOT IN ('hrms_app', 'hrms_platform') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'draft' THEN
      RAISE EXCEPTION 'A policy version is created as a draft and then published (got %)', NEW."status";
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'draft' THEN
      RAISE EXCEPTION 'A published policy version cannot be deleted';
    END IF;
    RETURN OLD;
  END IF;

  -- UPDATE
  IF OLD."status" = 'draft' THEN
    IF NEW."status" NOT IN ('draft', 'active') THEN
      RAISE EXCEPTION 'A draft can only be edited or published';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" = 'superseded' THEN
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'A superseded policy version cannot be changed';
    END IF;
    RETURN NEW;
  END IF;

  -- OLD is active: it may only be closed by its successor.
  IF NEW."id" IS DISTINCT FROM OLD."id"
     OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
     OR NEW."policyType" IS DISTINCT FROM OLD."policyType"
     OR NEW."scopeType" IS DISTINCT FROM OLD."scopeType"
     OR NEW."scopeId" IS DISTINCT FROM OLD."scopeId"
     OR NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."effectiveFrom" IS DISTINCT FROM OLD."effectiveFrom"
     OR NEW."config" IS DISTINCT FROM OLD."config"
     OR NEW."changeReason" IS DISTINCT FROM OLD."changeReason"
     OR NEW."createdBy" IS DISTINCT FROM OLD."createdBy"
     OR NEW."approvedBy" IS DISTINCT FROM OLD."approvedBy"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."status" NOT IN ('active', 'superseded') THEN
    RAISE EXCEPTION 'A published policy version cannot be edited; publish a new version instead';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS policy_version_guard ON "PolicyVersion";
CREATE TRIGGER policy_version_guard
  BEFORE INSERT OR UPDATE OR DELETE ON "PolicyVersion"
  FOR EACH ROW EXECUTE FUNCTION policy_version_guard();

-- ───────────── Grants and row-level security (spec 23) ─────────────
-- PolicyVersion: DELETE is for discarding a draft only (the trigger above refuses anything else).
-- PeriodLock: never deleted — a lock is reopened, which keeps its row.
GRANT SELECT, INSERT, UPDATE, DELETE ON "PolicyVersion" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT, UPDATE ON "PeriodLock" TO hrms_app, hrms_platform;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['PolicyVersion', 'PeriodLock'] LOOP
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

-- ───────────── The new permission, for tenants that already exist ─────────────
INSERT INTO "RoleGrant" ("id", "tenantId", "roleId", "permission", "scope")
SELECT gen_random_uuid()::text, d."tenantId", d."id", g."permission", g."scope"::"GrantScope"
FROM "RoleDefinition" d
JOIN (VALUES
    ('super_admin', 'policy:configure', 'all'),
    ('hr_admin', 'policy:configure', 'all')
) AS g("code", "permission", "scope") ON g."code" = d."code"
WHERE d."isSystem" = true
  AND NOT EXISTS (
    SELECT 1 FROM "RoleGrant" existing WHERE existing."roleId" = d."id" AND existing."permission" = g."permission"
  );

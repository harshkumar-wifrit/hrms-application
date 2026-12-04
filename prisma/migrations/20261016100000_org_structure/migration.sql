-- Spec 24 — organization structure: legal entities, branches, cost centres (PLT-001, HRO-001; decision PRD-5).
-- Generated DDL (prisma migrate diff), then hand-edited for three things Prisma cannot express:
--   1. the backfill: Employee.legalEntityId is NOT NULL, so every existing tenant gets one legal entity
--      named after the tenant and every existing employee is attached to it BEFORE the column is tightened;
--   2. table grants for the two runtime roles (spec 23 grants per table, not by default privileges);
--   3. row-level security on the three new tables, in the exact shape spec 23 gave the other tenant tables.
--
-- ROLL-BACK (additive; no existing data is changed except the new Employee columns):
--   ALTER TABLE "Employee" DROP COLUMN "legalEntityId", DROP COLUMN "branchId", DROP COLUMN "costCentreId";
--   DROP TABLE "Branch", "CostCentre", "LegalEntity";  DROP TYPE "OrgUnitStatus";

-- CreateEnum
CREATE TYPE "OrgUnitStatus" AS ENUM ('active', 'inactive');

-- CreateTable
CREATE TABLE "LegalEntity" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "legalName" TEXT,
    "fiscalYearStartMonth" INTEGER NOT NULL DEFAULT 4,
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalEntity_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LegalEntity_fiscalYearStartMonth_check" CHECK ("fiscalYearStartMonth" BETWEEN 1 AND 12)
);

-- CreateTable
CREATE TABLE "Branch" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "legalEntityId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT,
    "address" TEXT,
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'active',

    CONSTRAINT "Branch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CostCentre" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'active',

    CONSTRAINT "CostCentre_pkey" PRIMARY KEY ("id")
);

-- AlterTable: legalEntityId starts nullable so existing rows can be backfilled, then becomes NOT NULL below.
ALTER TABLE "Employee" ADD COLUMN     "branchId" TEXT,
ADD COLUMN     "costCentreId" TEXT,
ADD COLUMN     "legalEntityId" TEXT;

-- Backfill: one legal entity per existing tenant (named after it), every employee attached to it.
INSERT INTO "LegalEntity" ("id", "tenantId", "name")
SELECT gen_random_uuid()::text, t."id", t."name" FROM "Tenant" t;

UPDATE "Employee" e
SET "legalEntityId" = le."id"
FROM "LegalEntity" le
WHERE le."tenantId" = e."tenantId";

ALTER TABLE "Employee" ALTER COLUMN "legalEntityId" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "LegalEntity_tenantId_name_key" ON "LegalEntity"("tenantId", "name");

-- CreateIndex
CREATE INDEX "Branch_tenantId_idx" ON "Branch"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Branch_tenantId_legalEntityId_name_key" ON "Branch"("tenantId", "legalEntityId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "CostCentre_tenantId_code_key" ON "CostCentre"("tenantId", "code");

-- CreateIndex
CREATE INDEX "Employee_legalEntityId_idx" ON "Employee"("legalEntityId");

-- CreateIndex
CREATE INDEX "Employee_branchId_idx" ON "Employee"("branchId");

-- CreateIndex
CREATE INDEX "Employee_costCentreId_idx" ON "Employee"("costCentreId");

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Employee" ADD CONSTRAINT "Employee_costCentreId_fkey" FOREIGN KEY ("costCentreId") REFERENCES "CostCentre"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LegalEntity" ADD CONSTRAINT "LegalEntity_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Branch" ADD CONSTRAINT "Branch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Branch" ADD CONSTRAINT "Branch_legalEntityId_fkey" FOREIGN KEY ("legalEntityId") REFERENCES "LegalEntity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CostCentre" ADD CONSTRAINT "CostCentre_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Grants and row-level security (spec 23) ─────────────
-- No DELETE for either runtime role: these rows are deactivated, never deleted. (The schema owner can
-- still clean up; the integration harness truncates as the owner.)
GRANT SELECT, INSERT, UPDATE ON "LegalEntity", "Branch", "CostCentre" TO hrms_app, hrms_platform;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['LegalEntity', 'Branch', 'CostCentre'] LOOP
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

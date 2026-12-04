-- CreateEnum
CREATE TYPE "ProfileChangeKind" AS ENUM ('bank_account', 'legal_name', 'statutory_id', 'address');

-- CreateEnum
CREATE TYPE "ProfileChangeStatus" AS ENUM ('pending', 'sent_back', 'approved', 'rejected', 'withdrawn');

-- CreateTable
CREATE TABLE "ProfileChange" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "requesterUserId" TEXT NOT NULL,
    "kind" "ProfileChangeKind" NOT NULL,
    "statutoryType" "StatutoryIdType",
    "proposed" JSONB NOT NULL,
    "summary" JSONB NOT NULL,
    "status" "ProfileChangeStatus" NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "ProfileChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProfileChange_tenantId_employeeId_status_idx" ON "ProfileChange"("tenantId", "employeeId", "status");

-- AddForeignKey
ALTER TABLE "ProfileChange" ADD CONSTRAINT "ProfileChange_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfileChange" ADD CONSTRAINT "ProfileChange_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Spec 40: hand-written parts Prisma cannot express ─────────────

-- At most one OPEN change per employee, kind and (for identifiers) type. A second one is refused until the first is
-- decided or withdrawn, so two pending bank changes can never race each other into the record.
CREATE UNIQUE INDEX "ProfileChange_one_open_per_kind"
  ON "ProfileChange"("tenantId", "employeeId", "kind", "statutoryType") NULLS NOT DISTINCT
  WHERE "status" IN ('pending', 'sent_back');

-- Runtime roles: read, create and move a change through its states. Never delete: a decided change is history.
ALTER TYPE "BankAccountStatus" ADD VALUE IF NOT EXISTS 'rejected';
ALTER TYPE "BankAccountStatus" ADD VALUE IF NOT EXISTS 'withdrawn';

GRANT SELECT, INSERT, UPDATE ON "ProfileChange" TO hrms_app, hrms_platform;

-- Row-level security, the same policy as every tenant table (spec 23).
ALTER TABLE "ProfileChange" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ProfileChange" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "ProfileChange";
CREATE POLICY tenant_isolation ON "ProfileChange" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

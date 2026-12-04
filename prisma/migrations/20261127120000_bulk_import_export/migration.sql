-- Spec 41: tenant-scoped, auditable employee import batches and encrypted staged rows.
-- No existing employee data is changed. Raw staged payloads are erased after a successful commit or cancel.

CREATE TYPE "ImportKind" AS ENUM ('employees', 'employment_history');
CREATE TYPE "ImportBatchStatus" AS ENUM ('uploaded', 'validated', 'committed', 'failed', 'cancelled');
CREATE TYPE "ImportRowStatus" AS ENUM ('valid', 'invalid', 'imported', 'skipped');

CREATE TABLE "ImportBatch" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "uploadedBy" TEXT NOT NULL,
  "kind" "ImportKind" NOT NULL,
  "status" "ImportBatchStatus" NOT NULL DEFAULT 'uploaded',
  "mode" TEXT NOT NULL DEFAULT 'all_or_nothing',
  "fileName" TEXT NOT NULL,
  "fileHash" TEXT NOT NULL,
  "totalRows" INTEGER NOT NULL DEFAULT 0,
  "validRows" INTEGER NOT NULL DEFAULT 0,
  "invalidRows" INTEGER NOT NULL DEFAULT 0,
  "importedRows" INTEGER NOT NULL DEFAULT 0,
  "skippedRows" INTEGER NOT NULL DEFAULT 0,
  "failureMessage" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "validatedAt" TIMESTAMP(3),
  "committedAt" TIMESTAMP(3),
  "cancelledAt" TIMESTAMP(3),
  CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ImportBatch_mode_check" CHECK ("mode" IN ('all_or_nothing', 'partial')),
  CONSTRAINT "ImportBatch_counts_check" CHECK (
    "totalRows" >= 0 AND "validRows" >= 0 AND "invalidRows" >= 0 AND
    "importedRows" >= 0 AND "skippedRows" >= 0 AND "validRows" + "invalidRows" <= "totalRows"
  ),
  CONSTRAINT "ImportBatch_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ImportBatch_uploadedBy_fkey" FOREIGN KEY ("uploadedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ImportBatch_tenantId_id_key" ON "ImportBatch"("tenantId", "id");

CREATE TABLE "ImportRow" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "rowNumber" INTEGER NOT NULL,
  "encryptedData" JSONB NOT NULL,
  "errors" JSONB NOT NULL DEFAULT '[]',
  "status" "ImportRowStatus" NOT NULL DEFAULT 'valid',
  "employeeId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ImportRow_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ImportRow_rowNumber_check" CHECK ("rowNumber" >= 2),
  CONSTRAINT "ImportRow_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "ImportRow_tenantId_batchId_fkey" FOREIGN KEY ("tenantId", "batchId") REFERENCES "ImportBatch"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ImportBatch_tenantId_uploadedBy_createdAt_idx" ON "ImportBatch"("tenantId", "uploadedBy", "createdAt");
CREATE INDEX "ImportBatch_tenantId_status_createdAt_idx" ON "ImportBatch"("tenantId", "status", "createdAt");
CREATE UNIQUE INDEX "ImportRow_tenantId_batchId_rowNumber_key" ON "ImportRow"("tenantId", "batchId", "rowNumber");
CREATE INDEX "ImportRow_tenantId_batchId_status_rowNumber_idx" ON "ImportRow"("tenantId", "batchId", "status", "rowNumber");

GRANT SELECT, INSERT, UPDATE ON "ImportBatch", "ImportRow" TO hrms_app, hrms_platform;
ALTER TABLE "ImportBatch" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ImportBatch" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ImportBatch" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));
ALTER TABLE "ImportRow" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ImportRow" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ImportRow" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

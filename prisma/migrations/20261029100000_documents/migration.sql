-- Spec 36 — the document store: types, documents, expiry reminders (DOC-001, DOC-002, DOC-004, AU-05; PRD §13).
-- Generated DDL (prisma migrate diff), then hand-edited for what Prisma cannot express:
--   1. a sensitive document type is protected by the medical or disciplinary field group, never another one
--      (salary, bank and identity numbers are record fields, not documents);
--   2. table grants for the two runtime roles and row-level security, in the shape spec 23 gave the other tenant
--      tables. Nothing is ever deleted: no runtime role may DELETE a document, a type or a reminder (a document is
--      `removed` with a reason, a type is deactivated), and a reminder is never changed once sent;
--   3. BACK-FILL: the default document types (modules/documents/document-type-defaults.ts) for every existing tenant.
--      New tenants get theirs when they are created (modules/tenants/service.ts, prisma/seed.ts);
--   4. the daily `documents.expiry-scan` schedule (00:15 in each tenant's time zone), one row per existing tenant.
--
-- ROLL-BACK (additive; nothing existing is changed):
--   DELETE FROM "JobSchedule" WHERE "type" = 'documents.expiry-scan';
--   DROP TABLE "DocumentReminder", "Document", "DocumentType";
--   DROP TYPE "DocumentStatus";

-- CreateEnum
CREATE TYPE "DocumentStatus" AS ENUM ('awaiting_upload', 'pending_scan', 'clean', 'quarantined', 'removed');

-- CreateTable
CREATE TABLE "DocumentType" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isMandatory" BOOLEAN NOT NULL DEFAULT false,
    "requiresExpiry" BOOLEAN NOT NULL DEFAULT false,
    "reminderLeadDays" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "sensitiveGroup" "FieldGroup",
    "employeeCanView" BOOLEAN NOT NULL DEFAULT true,
    "employeeCanUpload" BOOLEAN NOT NULL DEFAULT false,
    "status" "OrgUnitStatus" NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentType_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Document" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "typeId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT,
    "storageKey" TEXT NOT NULL,
    "status" "DocumentStatus" NOT NULL DEFAULT 'awaiting_upload',
    "quarantineReason" TEXT,
    "expiresOn" DATE,
    "uploadedBy" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scannedAt" TIMESTAMP(3),
    "removedBy" TEXT,
    "removedAt" TIMESTAMP(3),
    "removeReason" TEXT,

    CONSTRAINT "Document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentReminder" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "leadDays" INTEGER NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentReminder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DocumentType_tenantId_code_key" ON "DocumentType"("tenantId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "Document_storageKey_key" ON "Document"("storageKey");

-- CreateIndex
CREATE INDEX "Document_tenantId_employeeId_status_idx" ON "Document"("tenantId", "employeeId", "status");

-- CreateIndex
CREATE INDEX "Document_tenantId_status_expiresOn_idx" ON "Document"("tenantId", "status", "expiresOn");

-- CreateIndex
CREATE INDEX "DocumentReminder_tenantId_idx" ON "DocumentReminder"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentReminder_documentId_leadDays_key" ON "DocumentReminder"("documentId", "leadDays");

-- AddForeignKey
ALTER TABLE "DocumentType" ADD CONSTRAINT "DocumentType_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_typeId_fkey" FOREIGN KEY ("typeId") REFERENCES "DocumentType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentReminder" ADD CONSTRAINT "DocumentReminder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DocumentReminder" ADD CONSTRAINT "DocumentReminder_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ───────────── A sensitive type is medical or disciplinary ─────────────
ALTER TABLE "DocumentType" ADD CONSTRAINT "DocumentType_sensitive_group_check"
  CHECK ("sensitiveGroup" IS NULL OR "sensitiveGroup" IN ('medical', 'disciplinary'));

ALTER TABLE "DocumentType" ADD CONSTRAINT "DocumentType_lead_days_check"
  CHECK ("reminderLeadDays" IS NOT NULL AND 0 <= ALL ("reminderLeadDays") AND 3650 >= ALL ("reminderLeadDays"));

-- ───────────── Grants and row-level security (spec 23) ─────────────
GRANT SELECT, INSERT, UPDATE ON "DocumentType" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT, UPDATE ON "Document" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT ON "DocumentReminder" TO hrms_app, hrms_platform;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['DocumentType', 'Document', 'DocumentReminder'] LOOP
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

-- ───────────── Back-fill: the default document types for every existing tenant ─────────────
-- Keep in step with DEFAULT_DOCUMENT_TYPES in modules/documents/document-type-defaults.ts.
INSERT INTO "DocumentType" ("id", "tenantId", "code", "name", "isMandatory", "requiresExpiry", "reminderLeadDays", "sensitiveGroup", "employeeCanView", "employeeCanUpload", "status", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, t."id", d.code, d.name, d.mandatory, false, d.leads, d.sensitive::"FieldGroup", d.can_view, d.can_upload, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Tenant" t
CROSS JOIN (VALUES
  ('id_proof', 'ID proof', true, ARRAY[60, 15]::integer[], NULL, true, true),
  ('address_proof', 'Address proof', true, ARRAY[]::integer[], NULL, true, true),
  ('education_certificate', 'Education certificate', false, ARRAY[]::integer[], NULL, true, true),
  ('offer_letter', 'Offer or appointment letter', false, ARRAY[]::integer[], NULL, true, false),
  ('medical_certificate', 'Medical certificate', false, ARRAY[]::integer[], 'medical', false, false),
  ('disciplinary_record', 'Disciplinary record', false, ARRAY[]::integer[], 'disciplinary', false, false)
) AS d(code, name, mandatory, leads, sensitive, can_view, can_upload)
WHERE NOT EXISTS (SELECT 1 FROM "DocumentType" x WHERE x."tenantId" = t."id" AND x."code" = d.code);

-- ───────────── The daily expiry scan (AU-05) ─────────────
INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'documents.expiry-scan', '15 0 * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t
WHERE NOT EXISTS (
  SELECT 1 FROM "JobSchedule" s WHERE s."tenantId" = t."id" AND s."type" = 'documents.expiry-scan'
);

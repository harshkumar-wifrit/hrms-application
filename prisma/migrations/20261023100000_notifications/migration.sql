-- Spec 30 — notifications v1: the in-app inbox, per-user preferences, the email delivery log and per-tenant
-- template overrides (NTF-001, NTF-002, NTF-005; PRD §6.3, §16).
-- Generated DDL (prisma migrate diff), then hand-edited for the constraints, grants and row-level security at the end.
--
-- WHO MAY TOUCH WHAT (grants are per table, not default privileges — spec 23):
--   "Notification"                  hrms_app: SELECT, INSERT, UPDATE (a read marks `readAt`). No DELETE: nothing removes
--                                   a notice; retention is a later job.
--   "NotificationPreference"        hrms_app: SELECT, INSERT, UPDATE. No DELETE: "back to default" is an update.
--   "NotificationDelivery"          hrms_app: SELECT, INSERT, UPDATE — the email job runs inside the tenant's context
--                                   as hrms_app and records each attempt; the log is the record of what happened.
--   "NotificationTemplateOverride"  hrms_app: SELECT, INSERT, UPDATE, DELETE (removing the row restores the default text).
--   hrms_platform reads all four (SELECT) and writes none: no platform path sends a notification today.
-- Row-level security is enabled and forced on all four, like every other table with a "tenantId".
--
-- ROLL-BACK (additive; every notice and delivery record is lost):
--   DROP TABLE "NotificationTemplateOverride"; DROP TABLE "NotificationDelivery"; DROP TABLE "NotificationPreference";
--   DROP TABLE "Notification"; DROP TYPE "DeliveryStatus"; DROP TYPE "NotificationChannel"; DROP TYPE "NotificationCategory";

-- CreateEnum
CREATE TYPE "NotificationCategory" AS ENUM ('security', 'approval', 'payroll', 'policy', 'general');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('in_app', 'email');

-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('queued', 'sent', 'failed', 'dead');

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "category" "NotificationCategory" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "link" TEXT,
    "data" JSONB,
    "inApp" BOOLEAN NOT NULL DEFAULT true,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationPreference" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT,
    "category" "NotificationCategory",
    "inApp" BOOLEAN NOT NULL DEFAULT true,
    "email" BOOLEAN NOT NULL DEFAULT true,
    "quietFrom" TEXT,
    "quietTo" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationDelivery" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "notificationId" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "providerMessageId" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationTemplateOverride" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationTemplateOverride_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Notification_tenantId_userId_readAt_createdAt_idx" ON "Notification"("tenantId", "userId", "readAt", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationPreference_tenantId_userId_idx" ON "NotificationPreference"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "NotificationDelivery_tenantId_status_createdAt_idx" ON "NotificationDelivery"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationDelivery_notificationId_idx" ON "NotificationDelivery"("notificationId");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationTemplateOverride_tenantId_type_channel_key" ON "NotificationTemplateOverride"("tenantId", "type", "channel");

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_notificationId_fkey" FOREIGN KEY ("notificationId") REFERENCES "Notification"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationTemplateOverride" ADD CONSTRAINT "NotificationTemplateOverride_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ───────────── Constraints Prisma cannot express ─────────────

-- A preference is about one type OR one category, never both and never neither.
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_one_target_check"
  CHECK (num_nonnulls("type", "category") = 1);

-- One row per user per type, and one per user per category. Two partial indexes, because NULLs are distinct in a
-- unique index (the CHECK above guarantees exactly one of the two columns is set on every row).
CREATE UNIQUE INDEX "NotificationPreference_user_type_key" ON "NotificationPreference" ("userId", "type") WHERE "type" IS NOT NULL;
CREATE UNIQUE INDEX "NotificationPreference_user_category_key" ON "NotificationPreference" ("userId", "category") WHERE "category" IS NOT NULL;

-- ───────────── Grants ─────────────

GRANT SELECT, INSERT, UPDATE ON "Notification", "NotificationPreference", "NotificationDelivery" TO hrms_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "NotificationTemplateOverride" TO hrms_app;
GRANT SELECT ON "Notification", "NotificationPreference", "NotificationDelivery", "NotificationTemplateOverride" TO hrms_platform;

-- ───────────── Row-level security ─────────────

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['Notification', 'NotificationPreference', 'NotificationDelivery', 'NotificationTemplateOverride']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL TO hrms_app
         USING ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), ''''))
         WITH CHECK ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      t
    );
  END LOOP;
END
$$;

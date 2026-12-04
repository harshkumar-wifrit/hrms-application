-- Spec 45 — notifications v2: delivery priority, quiet hours, daily digest, template editor (NTF-001, NTF-003; PRD §6.3).
-- Generated-style DDL, then hand-edited for the grants, row-level security and back-fill at the end.
--
-- Additive only: three columns on "NotificationDelivery" (defaults keep every existing row exactly as it was), five on
-- "Tenant", two new tables, one enum, one schedule per tenant. No row is changed or removed.
--
-- DEFAULTS DO NOT CHANGE BEHAVIOUR: quiet hours and the digest default start OFF for every tenant (existing and new),
-- so no email is held or digested until a company admin turns them on. "21:00"–"08:00" and "08:30" are placeholders
-- shown in the form until the pilot confirms them.
--
-- WHO MAY TOUCH WHAT (grants per table — spec 23):
--   "NotificationUserSetting"  hrms_app: SELECT, INSERT, UPDATE (a user's own choice; "back to company" is an update).
--   "NotificationDigest"       hrms_app: SELECT, INSERT, UPDATE (the digest job, in the tenant's context, records each
--                              attempt). No DELETE: the digest is the record of what was sent.
--   hrms_platform reads both (SELECT) and writes neither — the digest runs as a tenant job, not a platform one.
--   "Tenant" and "NotificationDelivery" keep their existing grants (hrms_app already has SELECT, UPDATE on its own
--   tenant row and SELECT, INSERT, UPDATE on deliveries).
-- Row-level security is enabled and forced on both new tables with the standard tenant_isolation policy.
--
-- SCHEDULE: one `notification.digest` JobSchedule per tenant, every 15 minutes in the tenant's zone. The handler decides
-- whether today's digest is due (the send time is a tenant setting, and hrms_app cannot rewrite JobSchedule rows).
--
-- ROLL-BACK:
--   DELETE FROM "JobSchedule" WHERE "type" = 'notification.digest';
--   ALTER TABLE "NotificationDelivery" DROP CONSTRAINT "NotificationDelivery_digestId_fkey";
--   DROP INDEX "NotificationDelivery_tenantId_digestPending_digestId_create_idx";
--   ALTER TABLE "NotificationDelivery" DROP COLUMN "heldUntil", DROP COLUMN "digestPending", DROP COLUMN "digestId";
--   DROP TABLE "NotificationDigest"; DROP TABLE "NotificationUserSetting"; DROP TYPE "QuietHoursMode";
--   ALTER TABLE "Tenant" DROP COLUMN "notifyQuietHoursEnabled", DROP COLUMN "notifyQuietFrom", DROP COLUMN "notifyQuietTo",
--     DROP COLUMN "notifyDigestDefault", DROP COLUMN "notifyDigestSendAt";

-- CreateEnum
CREATE TYPE "QuietHoursMode" AS ENUM ('company', 'custom', 'off');

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "notifyDigestDefault" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "notifyDigestSendAt" TEXT NOT NULL DEFAULT '08:30',
ADD COLUMN     "notifyQuietFrom" TEXT NOT NULL DEFAULT '21:00',
ADD COLUMN     "notifyQuietHoursEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "notifyQuietTo" TEXT NOT NULL DEFAULT '08:00';

-- AlterTable
ALTER TABLE "NotificationDelivery" ADD COLUMN     "digestId" TEXT,
ADD COLUMN     "digestPending" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "heldUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "NotificationUserSetting" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "quietMode" "QuietHoursMode" NOT NULL DEFAULT 'company',
    "quietFrom" TEXT,
    "quietTo" TEXT,
    "digestEnabled" BOOLEAN,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationUserSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationDigest" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "localDate" TEXT NOT NULL,
    "itemCount" INTEGER NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "providerMessageId" TEXT,
    "sendAfter" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationDigest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NotificationDelivery_tenantId_digestPending_digestId_create_idx" ON "NotificationDelivery"("tenantId", "digestPending", "digestId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationUserSetting_tenantId_userId_key" ON "NotificationUserSetting"("tenantId", "userId");

-- CreateIndex
CREATE INDEX "NotificationDigest_tenantId_status_idx" ON "NotificationDigest"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationDigest_tenantId_userId_localDate_key" ON "NotificationDigest"("tenantId", "userId", "localDate");

-- AddForeignKey
ALTER TABLE "NotificationDelivery" ADD CONSTRAINT "NotificationDelivery_digestId_fkey" FOREIGN KEY ("digestId") REFERENCES "NotificationDigest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationUserSetting" ADD CONSTRAINT "NotificationUserSetting_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationUserSetting" ADD CONSTRAINT "NotificationUserSetting_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationDigest" ADD CONSTRAINT "NotificationDigest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationDigest" ADD CONSTRAINT "NotificationDigest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Constraints Prisma cannot express ─────────────

-- A custom window names both ends; the other modes name neither. Times are "HH:MM" (also checked by the API).
ALTER TABLE "NotificationUserSetting" ADD CONSTRAINT "NotificationUserSetting_quiet_window_check"
  CHECK (
    ("quietMode" = 'custom' AND "quietFrom" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "quietTo" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "quietFrom" <> "quietTo")
    OR ("quietMode" <> 'custom' AND "quietFrom" IS NULL AND "quietTo" IS NULL)
  );

-- A digest is never empty (NTF-003: "no items, no email").
ALTER TABLE "NotificationDigest" ADD CONSTRAINT "NotificationDigest_itemCount_check" CHECK ("itemCount" > 0);

-- The tenant's times are "HH:MM"; the digest is on a quarter hour (the 15-minute tick).
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_notify_times_check"
  CHECK (
    "notifyQuietFrom" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND "notifyQuietTo" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND "notifyQuietFrom" <> "notifyQuietTo"
    AND "notifyDigestSendAt" ~ '^([01][0-9]|2[0-3]):(00|15|30|45)$'
  );

-- ───────────── Grants ─────────────

GRANT SELECT, INSERT, UPDATE ON "NotificationUserSetting", "NotificationDigest" TO hrms_app;
GRANT SELECT ON "NotificationUserSetting", "NotificationDigest" TO hrms_platform;

-- ───────────── Row-level security ─────────────

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['NotificationUserSetting', 'NotificationDigest']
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

-- ───────────── Back-fill: the digest tick for every existing tenant ─────────────

INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'notification.digest', '*/15 * * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t
WHERE NOT EXISTS (
  SELECT 1 FROM "JobSchedule" s WHERE s."tenantId" = t."id" AND s."type" = 'notification.digest'
);

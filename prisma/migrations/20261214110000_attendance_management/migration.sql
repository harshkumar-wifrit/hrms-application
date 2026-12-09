ALTER TABLE "Tenant" ADD COLUMN "locationCaptureEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "punchLocationRetentionDays" INTEGER NOT NULL DEFAULT 90,
  ADD COLUMN "punchLocationDryRunAt" TIMESTAMP(3),
  ADD COLUMN "missingPunchNoticeAt" TEXT NOT NULL DEFAULT '10:00',
  ADD COLUMN "locationNoticeVersion" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "locationNoticeText" TEXT;
ALTER TYPE "AttendanceStatus" ADD VALUE IF NOT EXISTS 'missing_punch';
ALTER TYPE "AttendanceStatus" ADD VALUE IF NOT EXISTS 'on_leave';
ALTER TYPE "AttendanceStatus" ADD VALUE IF NOT EXISTS 'corrected';
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_punchLocationRetentionDays_check" CHECK ("punchLocationRetentionDays" BETWEEN 1 AND 3650);
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_missingPunchNoticeAt_check" CHECK ("missingPunchNoticeAt" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
CREATE UNIQUE INDEX "PunchLog_tenantId_id_key" ON "PunchLog"("tenantId", "id");
CREATE UNIQUE INDEX "AttendanceDay_tenantId_id_key" ON "AttendanceDay"("tenantId", "id");
CREATE UNIQUE INDEX "PeriodLock_tenantId_id_key" ON "PeriodLock"("tenantId", "id");
ALTER TABLE "PunchLog" ADD COLUMN "distanceBand" TEXT;

CREATE TABLE "PunchLocation" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "punchId" TEXT NOT NULL UNIQUE,
  "latitude" DOUBLE PRECISION NOT NULL, "longitude" DOUBLE PRECISION NOT NULL,
  "accuracyMeters" DOUBLE PRECISION NOT NULL, "distanceMeters" DOUBLE PRECISION,
  "result" TEXT NOT NULL, "distanceBand" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "punchId") REFERENCES "PunchLog"("tenantId", "id") ON DELETE RESTRICT,
  CONSTRAINT "PunchLocation_valid" CHECK ("latitude" BETWEEN -90 AND 90 AND "longitude" BETWEEN -180 AND 180 AND
    "accuracyMeters" >= 0 AND "accuracyMeters" <= 100000 AND ("distanceMeters" IS NULL OR "distanceMeters" >= 0) AND
    "result" IN ('inside', 'outside', 'imprecise'))
);
CREATE INDEX "PunchLocation_tenantId_createdAt_idx" ON "PunchLocation"("tenantId", "createdAt");
GRANT SELECT, INSERT, DELETE ON "PunchLocation" TO hrms_app;
GRANT SELECT ON "PunchLocation" TO hrms_platform;

CREATE TABLE "PunchReview" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "punchId" TEXT NOT NULL,
  "reviewerUserId" TEXT NOT NULL, "note" TEXT NOT NULL,
  "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "punchId") REFERENCES "PunchLog"("tenantId", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("reviewerUserId") REFERENCES "User"("id") ON DELETE RESTRICT,
  CONSTRAINT "PunchReview_note_check" CHECK (length(trim("note")) > 0)
);
CREATE INDEX "PunchReview_tenantId_punchId_reviewedAt_idx" ON "PunchReview"("tenantId", "punchId", "reviewedAt");
GRANT SELECT, INSERT ON "PunchReview" TO hrms_app;
GRANT SELECT ON "PunchReview" TO hrms_platform;

CREATE TABLE "LocationAcknowledgement" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "employeeId" TEXT NOT NULL,
  "noticeVersion" INTEGER NOT NULL, "acknowledgedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT,
  UNIQUE ("tenantId", "employeeId", "noticeVersion")
);
GRANT SELECT, INSERT ON "LocationAcknowledgement" TO hrms_app;
GRANT SELECT ON "LocationAcknowledgement" TO hrms_platform;

ALTER TABLE "AttendanceDay" ADD COLUMN "netMinutes" INTEGER, ADD COLUMN "breakMinutes" INTEGER,
  ADD COLUMN "lateMinutes" INTEGER, ADD COLUMN "earlyExitMinutes" INTEGER,
  ADD COLUMN "flags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "leaveFraction" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN "lopFraction" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN "payableFraction" DOUBLE PRECISION NOT NULL DEFAULT 0,
  ADD COLUMN "policyVersionId" TEXT, ADD COLUMN "shiftVersionId" TEXT,
  ADD COLUMN "explanation" JSONB, ADD COLUMN "computedAt" TIMESTAMP(3), ADD COLUMN "inputsHash" TEXT;

CREATE TABLE "AttendanceDayRevision" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "dayId" TEXT NOT NULL,
  "reason" TEXT NOT NULL, "actorUserId" TEXT, "before" JSONB, "after" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "dayId") REFERENCES "AttendanceDay"("tenantId", "id") ON DELETE RESTRICT
);
CREATE INDEX "AttendanceDayRevision_tenantId_dayId_createdAt_idx" ON "AttendanceDayRevision"("tenantId", "dayId", "createdAt");
GRANT SELECT, INSERT ON "AttendanceDayRevision" TO hrms_app;
GRANT SELECT ON "AttendanceDayRevision" TO hrms_platform;
CREATE FUNCTION attendance_revision_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'AttendanceDayRevision is append-only'; END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER attendance_revision_no_change BEFORE UPDATE OR DELETE ON "AttendanceDayRevision"
  FOR EACH ROW EXECUTE FUNCTION attendance_revision_immutable();

CREATE TABLE "AttendanceRegularization" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "employeeId" TEXT NOT NULL,
  "date" DATE NOT NULL, "kind" TEXT NOT NULL, "reason" TEXT NOT NULL,
  "requestedInAt" TIMESTAMP(3), "requestedOutAt" TIMESTAMP(3),
  "status" TEXT NOT NULL DEFAULT 'pending', "approvalRequestId" TEXT UNIQUE,
  "policyVersionId" TEXT, "evidenceDocumentId" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("approvalRequestId") REFERENCES "ApprovalRequest"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("evidenceDocumentId") REFERENCES "Document"("id") ON DELETE RESTRICT
);
CREATE INDEX "AttendanceRegularization_tenantId_employeeId_date_idx" ON "AttendanceRegularization"("tenantId", "employeeId", "date");
CREATE UNIQUE INDEX "AttendanceRegularization_one_open" ON "AttendanceRegularization"("tenantId", "employeeId", "date") WHERE "status" IN ('pending', 'sent_back');
GRANT SELECT, INSERT, UPDATE ON "AttendanceRegularization" TO hrms_app;
GRANT SELECT ON "AttendanceRegularization" TO hrms_platform;

CREATE TABLE "PostLockAdjustment" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "periodLockId" TEXT NOT NULL,
  "attendanceDayId" TEXT NOT NULL, "beforePayableFraction" DOUBLE PRECISION NOT NULL,
  "afterPayableFraction" DOUBLE PRECISION NOT NULL, "beforeLopFraction" DOUBLE PRECISION NOT NULL,
  "afterLopFraction" DOUBLE PRECISION NOT NULL, "reason" TEXT NOT NULL, "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "periodLockId") REFERENCES "PeriodLock"("tenantId", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "attendanceDayId") REFERENCES "AttendanceDay"("tenantId", "id") ON DELETE RESTRICT
);
CREATE INDEX "PostLockAdjustment_tenantId_periodLockId_attendanceDayId_idx" ON "PostLockAdjustment"("tenantId", "periodLockId", "attendanceDayId");
GRANT SELECT, INSERT ON "PostLockAdjustment" TO hrms_app;
GRANT SELECT ON "PostLockAdjustment" TO hrms_platform;

CREATE TABLE "AttendanceNoticeClaim" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "employeeId" TEXT NOT NULL,
  "date" DATE NOT NULL, "type" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT,
  UNIQUE ("tenantId", "employeeId", "date", "type")
);
GRANT SELECT, INSERT ON "AttendanceNoticeClaim" TO hrms_app;
GRANT SELECT ON "AttendanceNoticeClaim" TO hrms_platform;

DO $$ DECLARE table_name TEXT; BEGIN
  FOREACH table_name IN ARRAY ARRAY['PunchLocation','PunchReview','LocationAcknowledgement','AttendanceDayRevision','AttendanceRegularization','PostLockAdjustment','AttendanceNoticeClaim'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL TO hrms_app USING ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), '''')) WITH CHECK ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), ''''))', table_name);
  END LOOP;
END $$;

-- Prevent duplicate active locks while preserving reopened history.
CREATE UNIQUE INDEX "PeriodLock_one_active_attendance" ON "PeriodLock"("tenantId", "legalEntityId", "kind", "periodStart", "periodEnd") WHERE "kind" = 'attendance' AND "reopenedAt" IS NULL;

INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'attendance.location-retention', '35 0 * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t WHERE NOT EXISTS (SELECT 1 FROM "JobSchedule" j WHERE j."tenantId" = t."id" AND j."type" = 'attendance.location-retention');
INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'attendance.process', '0 2 * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t WHERE NOT EXISTS (SELECT 1 FROM "JobSchedule" j WHERE j."tenantId" = t."id" AND j."type" = 'attendance.process');
INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'attendance.missing-punch-notice', '0 10 * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t WHERE NOT EXISTS (SELECT 1 FROM "JobSchedule" j WHERE j."tenantId" = t."id" AND j."type" = 'attendance.missing-punch-notice');
INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'attendance.lock-reminders', '15 9 * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t WHERE NOT EXISTS (SELECT 1 FROM "JobSchedule" j WHERE j."tenantId" = t."id" AND j."type" = 'attendance.lock-reminders');

INSERT INTO "DocumentType" ("id", "tenantId", "code", "name", "isMandatory", "requiresExpiry", "reminderLeadDays", "employeeCanView", "employeeCanUpload", "status", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, t."id", 'regularization_evidence', 'Attendance request evidence', false, false, ARRAY[]::INTEGER[], true, true, 'active', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Tenant" t WHERE NOT EXISTS (SELECT 1 FROM "DocumentType" d WHERE d."tenantId" = t."id" AND d."code" = 'regularization_evidence');

INSERT INTO "RoleGrant" ("id", "tenantId", "roleId", "permission", "scope")
SELECT gen_random_uuid()::text, d."tenantId", d."id", g.permission, g.scope::"GrantScope"
FROM "RoleDefinition" d JOIN (VALUES
 ('hr_admin','attendance:read-location','all'), ('hr_admin','attendance:approve','all'), ('hr_admin','attendance:lock','all'),
 ('hr_executive','attendance:read-location','department'), ('department_head','attendance:approve','department'),
 ('manager','attendance:approve','team'), ('payroll_admin','attendance:read-locked','all'),
 ('super_admin','attendance:regularize','self'), ('organization_admin','attendance:regularize','self'),
 ('hr_admin','attendance:regularize','self'), ('hr_executive','attendance:regularize','self'),
 ('payroll_admin','attendance:regularize','self'), ('finance_executive','attendance:regularize','self'),
 ('department_head','attendance:regularize','self'), ('manager','attendance:regularize','self'),
 ('team_lead','attendance:regularize','self'), ('recruiter','attendance:regularize','self'),
 ('it_asset_manager','attendance:regularize','self'), ('employee','attendance:regularize','self')
) AS g(code, permission, scope) ON g.code = d."code"
WHERE d."isSystem" = true AND NOT EXISTS (SELECT 1 FROM "RoleGrant" old WHERE old."roleId" = d."id" AND old."permission" = g.permission);

INSERT INTO "ApprovalChain" ("id", "tenantId", "requestType", "version", "steps", "status", "effectiveFrom", "changeReason", "createdBy", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'regularization', 1, '[{"kind":"reporting_manager","level":1}]'::jsonb,
  'active', DATE '2000-01-01', 'Initial attendance regularization chain', 'system', CURRENT_TIMESTAMP
FROM "Tenant" t WHERE NOT EXISTS (SELECT 1 FROM "ApprovalChain" c WHERE c."tenantId" = t."id" AND c."requestType" = 'regularization');

-- The original Payroll Admin system template had attendance:read at all. Scope changes made by tenants are retained.
DELETE FROM "RoleGrant" g USING "RoleDefinition" d
WHERE g."roleId" = d."id" AND d."isSystem" = true AND d."code" = 'payroll_admin'
  AND g."permission" = 'attendance:read' AND g."scope" = 'all';

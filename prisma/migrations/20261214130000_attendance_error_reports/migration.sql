CREATE TABLE "AttendanceErrorReport" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "employeeId" TEXT NOT NULL,
  "attendanceDayId" TEXT NOT NULL, "reason" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'open',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "resolvedAt" TIMESTAMP(3),
  "resolvedByUserId" TEXT, "resolutionReason" TEXT,
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "attendanceDayId") REFERENCES "AttendanceDay"("tenantId", "id") ON DELETE RESTRICT,
  CONSTRAINT "AttendanceErrorReport_status_check" CHECK ("status" IN ('open', 'resolved')),
  CONSTRAINT "AttendanceErrorReport_reason_check" CHECK (length(trim("reason")) > 0)
);
CREATE INDEX "AttendanceErrorReport_tenantId_status_createdAt_idx" ON "AttendanceErrorReport"("tenantId", "status", "createdAt");
CREATE INDEX "AttendanceErrorReport_tenantId_employeeId_attendanceDayId_idx" ON "AttendanceErrorReport"("tenantId", "employeeId", "attendanceDayId");
CREATE UNIQUE INDEX "AttendanceErrorReport_one_open" ON "AttendanceErrorReport"("tenantId", "employeeId", "attendanceDayId") WHERE "status" = 'open';
ALTER TABLE "AttendanceErrorReport" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AttendanceErrorReport" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AttendanceErrorReport" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT, UPDATE ON "AttendanceErrorReport" TO hrms_app;
GRANT SELECT ON "AttendanceErrorReport" TO hrms_platform;

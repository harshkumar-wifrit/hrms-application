-- Preserve the attendance figures HR finalized independently of later AttendanceDay overrides.
CREATE TABLE "AttendanceLockDay" (
  "id" TEXT PRIMARY KEY, "tenantId" TEXT NOT NULL, "periodLockId" TEXT NOT NULL,
  "attendanceDayId" TEXT NOT NULL, "employeeId" TEXT NOT NULL, "date" DATE NOT NULL,
  "status" "AttendanceStatus" NOT NULL, "firstInAt" TIMESTAMP(3), "lastOutAt" TIMESTAMP(3),
  "netMinutes" INTEGER, "flags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[], "policyVersionId" TEXT, "shiftVersionId" TEXT,
  "payableFraction" DOUBLE PRECISION NOT NULL, "lopFraction" DOUBLE PRECISION NOT NULL,
  "inputsHash" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "periodLockId") REFERENCES "PeriodLock"("tenantId", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "attendanceDayId") REFERENCES "AttendanceDay"("tenantId", "id") ON DELETE RESTRICT,
  FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT,
  UNIQUE ("tenantId", "periodLockId", "attendanceDayId")
);
CREATE INDEX "AttendanceLockDay_tenantId_employeeId_date_idx" ON "AttendanceLockDay"("tenantId", "employeeId", "date");
ALTER TABLE "AttendanceLockDay" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AttendanceLockDay" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AttendanceLockDay" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));
GRANT SELECT, INSERT ON "AttendanceLockDay" TO hrms_app;
GRANT SELECT ON "AttendanceLockDay" TO hrms_platform;
CREATE FUNCTION attendance_lock_day_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'AttendanceLockDay is append-only'; END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER attendance_lock_day_no_change BEFORE UPDATE OR DELETE ON "AttendanceLockDay"
  FOR EACH ROW EXECUTE FUNCTION attendance_lock_day_immutable();

ALTER TABLE "PostLockAdjustment" ADD COLUMN "beforeStatus" "AttendanceStatus" NOT NULL,
  ADD COLUMN "afterStatus" "AttendanceStatus" NOT NULL,
  ADD COLUMN "payableDelta" DOUBLE PRECISION NOT NULL,
  ADD COLUMN "lopDelta" DOUBLE PRECISION NOT NULL,
  ADD COLUMN "sourceType" TEXT NOT NULL DEFAULT 'hr_override',
  ADD COLUMN "sourceId" TEXT,
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'queued',
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "PostLockAdjustment" ADD CONSTRAINT "PostLockAdjustment_status_check" CHECK ("status" IN ('queued', 'voided_on_reopen'));
CREATE UNIQUE INDEX "PostLockAdjustment_tenantId_periodLockId_attendanceDayId_key" ON "PostLockAdjustment"("tenantId", "periodLockId", "attendanceDayId");
-- Only the adjustment amounts, its status (queued -> voided_on_reopen) and bookkeeping may change. The frozen
-- baseline columns and identity columns are never updatable by the runtime role, and the trigger below also
-- refuses any change to a voided adjustment, so the figures a reopen voided stay as they were.
GRANT UPDATE ("afterPayableFraction", "afterLopFraction", "afterStatus", "payableDelta", "lopDelta", "reason", "createdBy", "status", "updatedAt")
  ON "PostLockAdjustment" TO hrms_app;
CREATE FUNCTION post_lock_adjustment_guard() RETURNS trigger AS $$
BEGIN
  IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId" OR NEW."periodLockId" IS DISTINCT FROM OLD."periodLockId" OR
     NEW."attendanceDayId" IS DISTINCT FROM OLD."attendanceDayId" OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt" OR
     NEW."beforePayableFraction" IS DISTINCT FROM OLD."beforePayableFraction" OR NEW."beforeLopFraction" IS DISTINCT FROM OLD."beforeLopFraction" OR
     NEW."beforeStatus" IS DISTINCT FROM OLD."beforeStatus" THEN
    RAISE EXCEPTION 'PostLockAdjustment baseline is immutable';
  END IF;
  IF OLD."status" = 'voided_on_reopen' THEN
    RAISE EXCEPTION 'A voided PostLockAdjustment cannot change';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER post_lock_adjustment_guard_update BEFORE UPDATE ON "PostLockAdjustment"
  FOR EACH ROW EXECUTE FUNCTION post_lock_adjustment_guard();

-- Attendance lifecycle: configurable clock-in / automatic clock-out timing per shift, and system clock-out punches.
--
-- Additive only. Existing rows are not touched:
--  * ShiftVersion gains two nullable override columns. NULL = inherit the attendance rules policy (an explicit 0 is a
--    real value). The immutability trigger compares whole rows, so existing versions stay exactly as published.
--  * PunchSource gains 'system': the automatic clock-out appends a punch, never edits one (PunchLog stays append-only).
--    A system punch always names its employee and carries an idempotency key, so a retried closure cannot duplicate.

ALTER TYPE "PunchSource" ADD VALUE IF NOT EXISTS 'system';

ALTER TABLE "ShiftVersion"
  ADD COLUMN "earlyClockInMinutes" INTEGER,
  ADD COLUMN "autoClockOutMinutes" INTEGER;

ALTER TABLE "ShiftVersion" ADD CONSTRAINT "ShiftVersion_punch_window_check" CHECK (
  ("earlyClockInMinutes" IS NULL OR "earlyClockInMinutes" BETWEEN 0 AND 1440)
  AND ("autoClockOutMinutes" IS NULL OR "autoClockOutMinutes" BETWEEN 0 AND 1440)
);

-- The new enum value cannot be used as an enum literal in the transaction that adds it, so compare as text.
ALTER TABLE "PunchLog" ADD CONSTRAINT "PunchLog_system_identity_check"
  CHECK ("source"::text <> 'system' OR ("employeeId" IS NOT NULL AND "idempotencyKey" IS NOT NULL));

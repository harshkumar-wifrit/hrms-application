-- Existing device rows retain their device source and mapping. Nullable keys permit legacy and future device imports.
CREATE TYPE "PunchSource" AS ENUM ('web', 'mobile', 'device', 'import');
ALTER TYPE "PunchDirection" ADD VALUE IF NOT EXISTS 'break_start';
ALTER TYPE "PunchDirection" ADD VALUE IF NOT EXISTS 'break_end';

ALTER TABLE "PunchLog"
  ADD COLUMN "source" "PunchSource" NOT NULL DEFAULT 'device',
  ADD COLUMN "employeeId" TEXT,
  ADD COLUMN "capturedAt" TIMESTAMP(3),
  ADD COLUMN "idempotencyKey" TEXT,
  ADD COLUMN "reviewFlags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "clientMeta" JSONB,
  ADD COLUMN "replayResponse" JSONB,
  ALTER COLUMN "deviceId" DROP NOT NULL,
  ALTER COLUMN "deviceUserId" DROP NOT NULL;

ALTER TABLE "PunchLog" ADD CONSTRAINT "PunchLog_employeeId_fkey"
  FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PunchLog" ADD CONSTRAINT "PunchLog_source_identity_check"
  CHECK (("source" <> 'device' OR "deviceId" IS NOT NULL)
    AND ("source" NOT IN ('web', 'mobile') OR "employeeId" IS NOT NULL));
CREATE UNIQUE INDEX "PunchLog_tenantId_idempotencyKey_key" ON "PunchLog"("tenantId", "idempotencyKey");
CREATE INDEX "PunchLog_tenantId_employeeId_punchedAt_idx" ON "PunchLog"("tenantId", "employeeId", "punchedAt");

-- Preserve the existing append-only trigger and runtime-role revokes. A replay response is written on INSERT only.

-- Spec 28 — audit log v2 (PLT-006, AC-02; PRD §7 "editable by no role", §13 audit logging).
-- Generated DDL (prisma migrate diff), then hand-edited for the immutability section at the end:
--
--   1. AuditLog gains the request metadata (ip, userAgent, source, correlationId) and the throttle key
--      `sensitive.read` rows carry, plus the two indexes the PRD asks for (events by object, by actor).
--      Existing rows keep NULL in every new column.
--   2. AuditLog and PunchLog become immutable in the database, not by convention: UPDATE, DELETE and
--      TRUNCATE are revoked from both runtime roles (spec 23 already granted only SELECT, INSERT; this
--      states it again so a later broad GRANT cannot silently undo it), and a trigger raises on any row
--      UPDATE or DELETE from ANY role — the schema owner included.
--
-- ROLL-BACK (additive; the data in the new columns is lost):
--   DROP TRIGGER audit_log_immutable ON "AuditLog";  DROP TRIGGER punch_log_immutable ON "PunchLog";
--   DROP FUNCTION forbid_ledger_change();
--   DROP INDEX "AuditLog_tenantId_recordType_recordId_createdAt_idx", "AuditLog_tenantId_actorUserId_createdAt_idx",
--     "AuditLog_tenantId_throttleKey_createdAt_idx";
--   ALTER TABLE "AuditLog" DROP COLUMN "correlationId", DROP COLUMN "ip", DROP COLUMN "source",
--     DROP COLUMN "throttleKey", DROP COLUMN "userAgent";  DROP TYPE "AuditSource";
--
-- A migration or a test that really must remove ledger rows does it deliberately, in one transaction:
--   ALTER TABLE "AuditLog" DISABLE TRIGGER audit_log_immutable;  DELETE ...;  ALTER TABLE ... ENABLE TRIGGER ...;
-- (DDL is transactional in Postgres, so a failure part-way leaves the trigger enabled.) TRUNCATE is not a
-- row operation and does not fire it; the test harness uses it between runs, the app roles have no right to it.

-- CreateEnum
CREATE TYPE "AuditSource" AS ENUM ('web', 'api', 'job', 'device', 'system');

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "correlationId" TEXT,
ADD COLUMN     "ip" TEXT,
ADD COLUMN     "source" "AuditSource",
ADD COLUMN     "throttleKey" TEXT,
ADD COLUMN     "userAgent" TEXT;

-- CreateIndex
CREATE INDEX "AuditLog_tenantId_recordType_recordId_createdAt_idx" ON "AuditLog"("tenantId", "recordType", "recordId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_tenantId_actorUserId_createdAt_idx" ON "AuditLog"("tenantId", "actorUserId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_tenantId_throttleKey_createdAt_idx" ON "AuditLog"("tenantId", "throttleKey", "createdAt");

-- ───────────── Immutability ─────────────

REVOKE UPDATE, DELETE, TRUNCATE ON "AuditLog", "PunchLog" FROM hrms_app, hrms_platform;
-- PUBLIC holds nothing on these tables today; revoked too so a default privilege can never lend it.
REVOKE UPDATE, DELETE, TRUNCATE ON "AuditLog", "PunchLog" FROM PUBLIC;

CREATE OR REPLACE FUNCTION forbid_ledger_change() RETURNS trigger AS $$
BEGIN
  -- Default error class on purpose: a specific SQLSTATE such as restrict_violation is reported by Prisma as a
  -- "foreign key constraint violated", which hides this message from whoever just tried to edit the ledger.
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_immutable ON "AuditLog";
CREATE TRIGGER audit_log_immutable
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_change();

DROP TRIGGER IF EXISTS punch_log_immutable ON "PunchLog";
CREATE TRIGGER punch_log_immutable
  BEFORE UPDATE OR DELETE ON "PunchLog"
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_change();

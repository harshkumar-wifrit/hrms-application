CREATE TYPE "LeaveLedgerKind" AS ENUM (
  'opening', 'accrual', 'grant', 'debit', 'reversal', 'adjustment',
  'carry_forward', 'expiry', 'lapse', 'encashment_due', 'policy_adjustment'
);
ALTER TYPE "ImportKind" ADD VALUE 'leave_opening_balance';

CREATE UNIQUE INDEX "LeaveType_tenantId_id_key" ON "LeaveType"("tenantId", "id");
CREATE UNIQUE INDEX "PolicyVersion_tenantId_id_key" ON "PolicyVersion"("tenantId", "id");

CREATE TABLE "LeaveLedgerEntry" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "leaveTypeId" TEXT NOT NULL,
  "leaveYear" INTEGER NOT NULL,
  "effectiveDate" DATE NOT NULL,
  "amount" DECIMAL(7,2) NOT NULL,
  "kind" "LeaveLedgerKind" NOT NULL,
  "reason" TEXT NOT NULL,
  "sourceType" TEXT NOT NULL,
  "sourceId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "policyVersionId" TEXT,
  "createdBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LeaveLedgerEntry_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LeaveLedgerEntry_amount_check" CHECK ("amount" <> 0),
  CONSTRAINT "LeaveLedgerEntry_reason_check" CHECK (length(btrim("reason")) > 0),
  CONSTRAINT "LeaveLedgerEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT,
  CONSTRAINT "LeaveLedgerEntry_employee_fkey" FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT,
  CONSTRAINT "LeaveLedgerEntry_leaveType_fkey" FOREIGN KEY ("tenantId", "leaveTypeId") REFERENCES "LeaveType"("tenantId", "id") ON DELETE RESTRICT,
  CONSTRAINT "LeaveLedgerEntry_policyVersion_fkey" FOREIGN KEY ("tenantId", "policyVersionId") REFERENCES "PolicyVersion"("tenantId", "id") ON DELETE RESTRICT
);

CREATE UNIQUE INDEX "LeaveLedgerEntry_tenantId_idempotencyKey_key"
  ON "LeaveLedgerEntry"("tenantId", "idempotencyKey");
CREATE INDEX "LeaveLedgerEntry_tenantId_employeeId_leaveTypeId_effectiveDate_idx"
  ON "LeaveLedgerEntry"("tenantId", "employeeId", "leaveTypeId", "effectiveDate");
CREATE UNIQUE INDEX "LeaveLedgerEntry_one_reversal_per_source_key"
  ON "LeaveLedgerEntry"("tenantId", "sourceId") WHERE "kind" = 'reversal' AND "sourceType" = 'leave_ledger_entry';

REVOKE ALL ON "LeaveLedgerEntry" FROM PUBLIC;
GRANT SELECT, INSERT ON "LeaveLedgerEntry" TO hrms_app;
GRANT SELECT ON "LeaveLedgerEntry" TO hrms_platform;
REVOKE UPDATE, DELETE, TRUNCATE ON "LeaveLedgerEntry" FROM hrms_app, hrms_platform, PUBLIC;

ALTER TABLE "LeaveLedgerEntry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LeaveLedgerEntry" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "LeaveLedgerEntry" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

CREATE TRIGGER leave_ledger_immutable
  BEFORE UPDATE OR DELETE ON "LeaveLedgerEntry"
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_change();

-- The former table had no production reader or writer. Refuse to remove it if this
-- database contains records; Claude must inspect and migrate any meaningful data.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "LeaveBalance" LIMIT 1) THEN
    RAISE EXCEPTION 'LeaveBalance contains rows; inspect and migrate them before applying Spec 58';
  END IF;
END $$;
DROP TABLE "LeaveBalance";

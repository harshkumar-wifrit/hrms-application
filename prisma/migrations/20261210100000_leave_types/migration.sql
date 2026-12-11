CREATE TABLE "LeaveType" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "paid" BOOLEAN NOT NULL,
  "unit" TEXT NOT NULL,
  "status" "OrgUnitStatus" NOT NULL DEFAULT 'active',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "LeaveType_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LeaveType_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "LeaveType_category_check" CHECK ("category" IN ('casual','sick','earned','maternity','paternity','bereavement','marriage','unpaid','floating_holiday','other')),
  CONSTRAINT "LeaveType_unit_check" CHECK ("unit" IN ('day','hour')),
  CONSTRAINT "LeaveType_code_check" CHECK ("code" = upper("code"))
);

CREATE UNIQUE INDEX "LeaveType_tenantId_code_key" ON "LeaveType"("tenantId", "code");

CREATE FUNCTION leave_type_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
     OR NEW."code" IS DISTINCT FROM OLD."code"
     OR NEW."category" IS DISTINCT FROM OLD."category"
     OR NEW."paid" IS DISTINCT FROM OLD."paid"
     OR NEW."unit" IS DISTINCT FROM OLD."unit" THEN
    RAISE EXCEPTION 'LeaveType_identity_immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "LeaveType_guard" BEFORE UPDATE ON "LeaveType"
  FOR EACH ROW EXECUTE FUNCTION leave_type_guard();

GRANT SELECT, INSERT, UPDATE ON "LeaveType" TO hrms_app;
GRANT SELECT ON "LeaveType" TO hrms_platform;
ALTER TABLE "LeaveType" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LeaveType" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "LeaveType" FOR ALL TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

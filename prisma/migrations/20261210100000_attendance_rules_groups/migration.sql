-- Spec 50 — employee policy groups. Membership history is retained; active ranges cannot overlap for an employee.
-- All rows are tenant-scoped and protected by the existing RLS pattern.

CREATE TABLE "EmployeeGroup" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "status" "OrgUnitStatus" NOT NULL DEFAULT 'active',
  "createdBy" TEXT NOT NULL,
  "updatedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "EmployeeGroup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "EmployeeGroupMembership" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "employeeId" TEXT NOT NULL,
  "groupId" TEXT NOT NULL,
  "effectiveFrom" DATE NOT NULL,
  "effectiveTo" DATE,
  "assignedBy" TEXT NOT NULL,
  "cancelledAt" TIMESTAMP(3),
  "cancelledBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EmployeeGroupMembership_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EmployeeGroupMembership_range_check" CHECK ("effectiveTo" IS NULL OR "effectiveTo" >= "effectiveFrom"),
  CONSTRAINT "EmployeeGroupMembership_cancel_check" CHECK (("cancelledAt" IS NULL) = ("cancelledBy" IS NULL))
);

CREATE UNIQUE INDEX "EmployeeGroup_tenantId_code_key" ON "EmployeeGroup"("tenantId", "code");
CREATE UNIQUE INDEX "EmployeeGroup_tenantId_id_key" ON "EmployeeGroup"("tenantId", "id");
CREATE INDEX "EmployeeGroup_tenantId_status_name_idx" ON "EmployeeGroup"("tenantId", "status", "name");
CREATE UNIQUE INDEX "EmployeeGroupMembership_tenantId_id_key" ON "EmployeeGroupMembership"("tenantId", "id");
CREATE INDEX "EmployeeGroupMembership_tenantId_employeeId_effectiveFrom_idx" ON "EmployeeGroupMembership"("tenantId", "employeeId", "effectiveFrom");
CREATE INDEX "EmployeeGroupMembership_tenantId_groupId_effectiveFrom_idx" ON "EmployeeGroupMembership"("tenantId", "groupId", "effectiveFrom");

ALTER TABLE "EmployeeGroup" ADD CONSTRAINT "EmployeeGroup_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmployeeGroupMembership" ADD CONSTRAINT "EmployeeGroupMembership_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmployeeGroupMembership" ADD CONSTRAINT "EmployeeGroupMembership_tenant_employee_fkey"
  FOREIGN KEY ("tenantId", "employeeId") REFERENCES "Employee"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EmployeeGroupMembership" ADD CONSTRAINT "EmployeeGroupMembership_tenant_group_fkey"
  FOREIGN KEY ("tenantId", "groupId") REFERENCES "EmployeeGroup"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One policy group per employee on any date, including under concurrent assignment requests.
ALTER TABLE "EmployeeGroupMembership" ADD CONSTRAINT "EmployeeGroupMembership_no_overlap" EXCLUDE USING gist (
  "tenantId" WITH =,
  "employeeId" WITH =,
  daterange("effectiveFrom", "effectiveTo", '[]') WITH &&
) WHERE ("cancelledAt" IS NULL);

GRANT SELECT, INSERT, UPDATE ON "EmployeeGroup" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT, UPDATE ON "EmployeeGroupMembership" TO hrms_app, hrms_platform;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['EmployeeGroup', 'EmployeeGroupMembership'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL TO hrms_app USING ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), '''')) WITH CHECK ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), ''''))', t);
    EXECUTE format('CREATE POLICY platform_read ON %I FOR SELECT TO hrms_platform USING (true)', t);
  END LOOP;
END
$$;

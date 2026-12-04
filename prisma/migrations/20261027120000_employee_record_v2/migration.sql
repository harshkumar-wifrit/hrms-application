-- Spec 34 — employee record v2: personal, education, statutory, bank, emergency contacts and dependents, duplicate
-- detection, and generated employee codes (EMP-001, EMP-003, EMP-005, EMP-006; PRD §11).
-- Generated DDL (prisma migrate diff), then hand-edited for what Prisma cannot express:
--   1. at most one active primary bank account per employee, as a partial unique index;
--   2. CHECK constraints on the "last four" columns, the only plain part of an encrypted number that is ever stored;
--   3. table grants for the two runtime roles and row-level security, in the shape spec 23 gave the other tenant tables.
--      Education rows and contacts are replaced as a list, so they may be deleted; a bank account is replaced (status),
--      an identifier is corrected in place, and a counter only moves forward, so none of those three may be deleted;
--   4. the new default grants, copied into tenants that already exist, only where missing so a tenant's own edits survive
--      (a snapshot of apps/api/src/lib/access/role-templates.ts):
--        - `employee:read-personal` (new key): who sees the personal sections. Super Admin, Organization Admin, HR Admin
--          and the Auditor company-wide, HR Executive within their department, an Employee on their own record. Manager,
--          Team Lead, Department Head and Payroll Admin are the PRD's "limited" profiles and do not get it;
--        - HR Admin: `field:statutory_id:read|write` and `field:medical:read|write` (decision in decisions-made.md, Spec 34:
--          the PRD matrix names no default holder for identity numbers or medical data). Bank stays the PRD's: Payroll
--          Admin edits it, HR Admin reaches it only through a FieldGrant.
-- Existing employees get NULLs in the new columns and no rows in the new tables; nothing is back-filled.
--
-- ROLL-BACK (additive; nothing existing is changed):
--   DELETE FROM "RoleGrant" WHERE "permission" = 'employee:read-personal'
--     OR ("permission" IN ('field:statutory_id:read', 'field:statutory_id:write', 'field:medical:read', 'field:medical:write')
--         AND "roleId" IN (SELECT "id" FROM "RoleDefinition" WHERE "code" = 'hr_admin' AND "isSystem"));
--   DROP TABLE "EmployeeCodeCounter", "DependentContact", "StatutoryIdentifier", "BankAccount", "EmployeeEducation";
--   DROP TYPE "ContactKind", "StatutoryIdType", "BankAccountStatus";
--   ALTER TABLE "Employee" DROP COLUMN "dateOfBirth", DROP COLUMN "gender", DROP COLUMN "personalEmail",
--     DROP COLUMN "currentAddress", DROP COLUMN "permanentAddress", DROP COLUMN "maritalStatus", DROP COLUMN "nationality";

-- CreateEnum
CREATE TYPE "BankAccountStatus" AS ENUM ('active', 'pending', 'replaced');

-- CreateEnum
CREATE TYPE "StatutoryIdType" AS ENUM ('pan', 'uan', 'passport');

-- CreateEnum
CREATE TYPE "ContactKind" AS ENUM ('emergency', 'dependent');

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "currentAddress" JSONB,
ADD COLUMN     "dateOfBirth" DATE,
ADD COLUMN     "gender" TEXT,
ADD COLUMN     "maritalStatus" TEXT,
ADD COLUMN     "nationality" TEXT,
ADD COLUMN     "permanentAddress" JSONB,
ADD COLUMN     "personalEmail" TEXT;

-- CreateTable
CREATE TABLE "EmployeeEducation" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "institution" TEXT NOT NULL,
    "field" TEXT,
    "yearFrom" INTEGER,
    "yearTo" INTEGER,
    "grade" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployeeEducation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankAccount" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "accountNumber" JSONB NOT NULL,
    "accountLast4" TEXT NOT NULL,
    "ifsc" JSONB NOT NULL,
    "bankName" TEXT NOT NULL,
    "holderName" TEXT NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "status" "BankAccountStatus" NOT NULL DEFAULT 'active',
    "effectiveFrom" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BankAccount_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BankAccount_last4_check" CHECK (char_length("accountLast4") BETWEEN 1 AND 4)
);

-- CreateTable
CREATE TABLE "StatutoryIdentifier" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "type" "StatutoryIdType" NOT NULL,
    "value" JSONB NOT NULL,
    "valueHash" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "expiresOn" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StatutoryIdentifier_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StatutoryIdentifier_last4_check" CHECK (char_length("last4") BETWEEN 1 AND 4)
);

-- CreateTable
CREATE TABLE "DependentContact" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "kind" "ContactKind" NOT NULL,
    "name" TEXT NOT NULL,
    "relationship" TEXT NOT NULL,
    "phone" TEXT,
    "dateOfBirth" DATE,
    "isMedicalRelevant" BOOLEAN,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DependentContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeCodeCounter" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "series" TEXT NOT NULL,
    "lastValue" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeCodeCounter_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "EmployeeCodeCounter_lastValue_check" CHECK ("lastValue" >= 0)
);

-- CreateIndex
CREATE INDEX "EmployeeEducation_tenantId_employeeId_idx" ON "EmployeeEducation"("tenantId", "employeeId");

-- CreateIndex
CREATE INDEX "BankAccount_tenantId_employeeId_idx" ON "BankAccount"("tenantId", "employeeId");

-- CreateIndex
CREATE INDEX "StatutoryIdentifier_tenantId_idx" ON "StatutoryIdentifier"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "StatutoryIdentifier_tenantId_type_valueHash_key" ON "StatutoryIdentifier"("tenantId", "type", "valueHash");

-- CreateIndex
CREATE UNIQUE INDEX "StatutoryIdentifier_employeeId_type_key" ON "StatutoryIdentifier"("employeeId", "type");

-- CreateIndex
CREATE INDEX "DependentContact_tenantId_employeeId_kind_idx" ON "DependentContact"("tenantId", "employeeId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeCodeCounter_tenantId_series_key" ON "EmployeeCodeCounter"("tenantId", "series");

-- One active primary account per employee: the account salary is paid into is never ambiguous.
CREATE UNIQUE INDEX "BankAccount_one_primary_per_employee"
  ON "BankAccount"("employeeId") WHERE "isPrimary" AND "status" = 'active';

-- AddForeignKey
ALTER TABLE "EmployeeEducation" ADD CONSTRAINT "EmployeeEducation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeEducation" ADD CONSTRAINT "EmployeeEducation_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankAccount" ADD CONSTRAINT "BankAccount_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankAccount" ADD CONSTRAINT "BankAccount_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatutoryIdentifier" ADD CONSTRAINT "StatutoryIdentifier_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StatutoryIdentifier" ADD CONSTRAINT "StatutoryIdentifier_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DependentContact" ADD CONSTRAINT "DependentContact_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DependentContact" ADD CONSTRAINT "DependentContact_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeCodeCounter" ADD CONSTRAINT "EmployeeCodeCounter_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Grants and row-level security (spec 23) ─────────────
GRANT SELECT, INSERT, UPDATE, DELETE ON "EmployeeEducation", "DependentContact" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT, UPDATE ON "BankAccount", "StatutoryIdentifier", "EmployeeCodeCounter" TO hrms_app, hrms_platform;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['EmployeeEducation', 'BankAccount', 'StatutoryIdentifier', 'DependentContact', 'EmployeeCodeCounter'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR ALL TO hrms_app '
      || 'USING ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), '''')) '
      || 'WITH CHECK ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      t
    );
  END LOOP;
END
$$;

-- ───────────── The new default grants, for tenants that already exist ─────────────
INSERT INTO "RoleGrant" ("id", "tenantId", "roleId", "permission", "scope")
SELECT gen_random_uuid()::text, d."tenantId", d."id", g."permission", g."scope"::"GrantScope"
FROM "RoleDefinition" d
JOIN (VALUES
    ('super_admin', 'employee:read-personal', 'all'),
    ('organization_admin', 'employee:read-personal', 'all'),
    ('hr_admin', 'employee:read-personal', 'all'),
    ('hr_executive', 'employee:read-personal', 'department'),
    ('employee', 'employee:read-personal', 'self'),
    ('auditor', 'employee:read-personal', 'all'),
    ('hr_admin', 'field:statutory_id:read', 'all'),
    ('hr_admin', 'field:statutory_id:write', 'all'),
    ('hr_admin', 'field:medical:read', 'all'),
    ('hr_admin', 'field:medical:write', 'all')
) AS g("code", "permission", "scope") ON g."code" = d."code"
WHERE d."isSystem" = true
  AND NOT EXISTS (
    SELECT 1 FROM "RoleGrant" existing WHERE existing."roleId" = d."id" AND existing."permission" = g."permission"
  );

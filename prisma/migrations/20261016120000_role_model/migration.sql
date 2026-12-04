-- Spec 25 — role model: 13 role templates, scopes, multi-role users (PLT-004, MGR-003; decision PRD-3).
-- Generated DDL (prisma migrate diff), then hand-edited for what Prisma cannot express:
--   1. a CHECK that a UserRole carries at most one scope target, and a unique index that treats the three
--      nullable targets as values (Prisma's @@unique would let two untargeted duplicates through, because
--      Postgres treats NULLs as distinct);
--   2. the backfill: the 13 templates (generated from apps/api/src/lib/role-templates.ts at authoring time —
--      this is a snapshot, later edits to that file do not rewrite history) copied into every existing
--      tenant, and every existing login given the UserRole its old role maps to
--      (tenant_admin → super_admin, hr → hr_admin, manager → manager, employee → employee);
--   3. table grants for the two runtime roles (spec 23 grants per table, not by default privileges);
--   4. row-level security on the three new tables, in the exact shape spec 23 gave the other tenant tables.
-- User.role is untouched: it stays the primary role (landing page, label, token) and carries no authority.
--
-- ROLL-BACK (additive; no existing column is changed):
--   DROP TABLE "UserRole", "RoleGrant", "RoleDefinition";  DROP TYPE "GrantScope", "RoleStatus";

-- CreateEnum
CREATE TYPE "RoleStatus" AS ENUM ('active', 'inactive');

-- CreateEnum
CREATE TYPE "GrantScope" AS ENUM ('all', 'entity', 'branch', 'department', 'team', 'self', 'none');

-- CreateTable
CREATE TABLE "RoleDefinition" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "basedOn" TEXT,
    "status" "RoleStatus" NOT NULL DEFAULT 'active',

    CONSTRAINT "RoleDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RoleGrant" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "permission" TEXT NOT NULL,
    "scope" "GrantScope" NOT NULL,

    CONSTRAINT "RoleGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserRole" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "scopeEntityId" TEXT,
    "scopeBranchId" TEXT,
    "scopeDepartmentId" TEXT,
    "grantedBy" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserRole_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RoleDefinition_tenantId_idx" ON "RoleDefinition"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "RoleDefinition_tenantId_code_key" ON "RoleDefinition"("tenantId", "code");

-- CreateIndex
CREATE INDEX "RoleGrant_tenantId_idx" ON "RoleGrant"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "RoleGrant_roleId_permission_key" ON "RoleGrant"("roleId", "permission");

-- CreateIndex
CREATE INDEX "UserRole_tenantId_idx" ON "UserRole"("tenantId");

-- CreateIndex
CREATE INDEX "UserRole_userId_idx" ON "UserRole"("userId");

-- CreateIndex
CREATE INDEX "UserRole_roleId_idx" ON "UserRole"("roleId");

-- AddForeignKey
ALTER TABLE "RoleDefinition" ADD CONSTRAINT "RoleDefinition_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoleGrant" ADD CONSTRAINT "RoleGrant_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoleGrant" ADD CONSTRAINT "RoleGrant_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "RoleDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "RoleDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A role assignment names at most one target (a legal entity, a branch or a department).
ALTER TABLE "UserRole" ADD CONSTRAINT "UserRole_single_target_check"
  CHECK (num_nonnulls("scopeEntityId", "scopeBranchId", "scopeDepartmentId") <= 1);

-- The same role with the same target cannot be assigned twice. COALESCE because NULLs are distinct in a unique index.
CREATE UNIQUE INDEX "UserRole_user_role_target_key" ON "UserRole" (
  "userId", "roleId", COALESCE("scopeEntityId", ''), COALESCE("scopeBranchId", ''), COALESCE("scopeDepartmentId", '')
);

-- ───────────── Backfill ─────────────
-- The 13 templates, once per existing tenant.
INSERT INTO "RoleDefinition" ("id", "tenantId", "code", "name", "isSystem")
SELECT gen_random_uuid()::text, t."id", r."code", r."name", true
FROM "Tenant" t
CROSS JOIN (VALUES
    ('super_admin', 'Super Admin'),
    ('organization_admin', 'Organization Admin'),
    ('hr_admin', 'HR Admin'),
    ('hr_executive', 'HR Executive'),
    ('payroll_admin', 'Payroll Admin'),
    ('finance_executive', 'Finance Executive'),
    ('department_head', 'Department Head'),
    ('manager', 'Manager'),
    ('team_lead', 'Team Lead'),
    ('recruiter', 'Recruiter'),
    ('it_asset_manager', 'IT or Asset Manager'),
    ('employee', 'Employee'),
    ('auditor', 'Auditor or Read-Only')
) AS r("code", "name");

-- Their grants.
INSERT INTO "RoleGrant" ("id", "tenantId", "roleId", "permission", "scope")
SELECT gen_random_uuid()::text, d."tenantId", d."id", g."permission", g."scope"::"GrantScope"
FROM "RoleDefinition" d
JOIN (VALUES
    ('super_admin', 'employee:read', 'all'),
    ('super_admin', 'employee:write', 'all'),
    ('super_admin', 'employee:import', 'all'),
    ('super_admin', 'employee:export', 'all'),
    ('super_admin', 'org:manage', 'all'),
    ('super_admin', 'attendance:read', 'all'),
    ('super_admin', 'attendance:correct', 'all'),
    ('super_admin', 'attendance:check-in', 'self'),
    ('super_admin', 'leave:apply', 'self'),
    ('super_admin', 'leave:approve', 'all'),
    ('super_admin', 'leave:policy', 'all'),
    ('super_admin', 'device:map-users', 'all'),
    ('super_admin', 'report:view', 'all'),
    ('super_admin', 'report:export', 'all'),
    ('super_admin', 'settings:manage', 'all'),
    ('super_admin', 'role:manage', 'all'),
    ('super_admin', 'audit:read', 'all'),
    ('super_admin', 'audit:export', 'all'),
    ('super_admin', 'document:view', 'all'),
    ('super_admin', 'document:upload', 'all'),
    ('super_admin', 'document:manage', 'all'),
    ('super_admin', 'approval:act', 'all'),
    ('super_admin', 'approval:configure', 'all'),
    ('organization_admin', 'employee:read', 'all'),
    ('organization_admin', 'employee:write', 'all'),
    ('organization_admin', 'employee:import', 'all'),
    ('organization_admin', 'employee:export', 'all'),
    ('organization_admin', 'org:manage', 'all'),
    ('organization_admin', 'attendance:read', 'all'),
    ('organization_admin', 'attendance:correct', 'all'),
    ('organization_admin', 'attendance:check-in', 'self'),
    ('organization_admin', 'leave:apply', 'self'),
    ('organization_admin', 'report:view', 'all'),
    ('organization_admin', 'report:export', 'all'),
    ('organization_admin', 'audit:read', 'all'),
    ('organization_admin', 'audit:export', 'all'),
    ('organization_admin', 'document:view', 'all'),
    ('organization_admin', 'document:upload', 'all'),
    ('organization_admin', 'approval:configure', 'all'),
    ('hr_admin', 'employee:read', 'all'),
    ('hr_admin', 'employee:write', 'all'),
    ('hr_admin', 'employee:import', 'all'),
    ('hr_admin', 'employee:export', 'all'),
    ('hr_admin', 'org:manage', 'all'),
    ('hr_admin', 'attendance:read', 'all'),
    ('hr_admin', 'attendance:correct', 'all'),
    ('hr_admin', 'attendance:check-in', 'self'),
    ('hr_admin', 'leave:apply', 'self'),
    ('hr_admin', 'leave:approve', 'all'),
    ('hr_admin', 'leave:policy', 'all'),
    ('hr_admin', 'device:map-users', 'all'),
    ('hr_admin', 'report:view', 'all'),
    ('hr_admin', 'report:export', 'all'),
    ('hr_admin', 'document:view', 'all'),
    ('hr_admin', 'document:upload', 'all'),
    ('hr_admin', 'document:manage', 'all'),
    ('hr_admin', 'approval:act', 'all'),
    ('hr_executive', 'employee:read', 'department'),
    ('hr_executive', 'employee:write', 'department'),
    ('hr_executive', 'attendance:read', 'department'),
    ('hr_executive', 'attendance:correct', 'department'),
    ('hr_executive', 'attendance:check-in', 'self'),
    ('hr_executive', 'leave:apply', 'self'),
    ('hr_executive', 'report:view', 'department'),
    ('hr_executive', 'document:view', 'department'),
    ('hr_executive', 'document:upload', 'department'),
    ('payroll_admin', 'employee:read', 'all'),
    ('payroll_admin', 'attendance:read', 'all'),
    ('payroll_admin', 'attendance:check-in', 'self'),
    ('payroll_admin', 'leave:apply', 'self'),
    ('payroll_admin', 'report:view', 'all'),
    ('payroll_admin', 'report:export', 'all'),
    ('finance_executive', 'attendance:check-in', 'self'),
    ('finance_executive', 'leave:apply', 'self'),
    ('finance_executive', 'report:view', 'all'),
    ('finance_executive', 'report:export', 'all'),
    ('finance_executive', 'approval:act', 'all'),
    ('department_head', 'employee:read', 'department'),
    ('department_head', 'attendance:read', 'department'),
    ('department_head', 'attendance:check-in', 'self'),
    ('department_head', 'leave:apply', 'self'),
    ('department_head', 'leave:approve', 'department'),
    ('department_head', 'report:view', 'department'),
    ('department_head', 'approval:act', 'department'),
    ('manager', 'employee:read', 'team'),
    ('manager', 'attendance:read', 'team'),
    ('manager', 'attendance:check-in', 'self'),
    ('manager', 'leave:apply', 'self'),
    ('manager', 'leave:approve', 'team'),
    ('manager', 'report:view', 'team'),
    ('manager', 'report:export', 'team'),
    ('manager', 'approval:act', 'team'),
    ('team_lead', 'employee:read', 'team'),
    ('team_lead', 'attendance:read', 'team'),
    ('team_lead', 'attendance:check-in', 'self'),
    ('team_lead', 'leave:apply', 'self'),
    ('team_lead', 'report:view', 'team'),
    ('recruiter', 'attendance:check-in', 'self'),
    ('recruiter', 'leave:apply', 'self'),
    ('it_asset_manager', 'attendance:check-in', 'self'),
    ('it_asset_manager', 'leave:apply', 'self'),
    ('employee', 'employee:read', 'self'),
    ('employee', 'attendance:read', 'self'),
    ('employee', 'attendance:check-in', 'self'),
    ('employee', 'leave:apply', 'self'),
    ('employee', 'document:view', 'self'),
    ('employee', 'document:upload', 'self'),
    ('auditor', 'employee:read', 'all'),
    ('auditor', 'attendance:read', 'all'),
    ('auditor', 'report:view', 'all'),
    ('auditor', 'report:export', 'all'),
    ('auditor', 'audit:read', 'all'),
    ('auditor', 'audit:export', 'all')
) AS g("code", "permission", "scope") ON g."code" = d."code";

-- Every existing login keeps exactly the access its old role gave it: one UserRole each. A platform_admin
-- has no tenant and stays outside the model.
INSERT INTO "UserRole" ("id", "tenantId", "userId", "roleId", "grantedBy")
SELECT gen_random_uuid()::text, u."tenantId", u."id", d."id", 'system'
FROM "User" u
JOIN "RoleDefinition" d
  ON d."tenantId" = u."tenantId"
 AND d."code" = CASE u."role"::text
       WHEN 'tenant_admin' THEN 'super_admin'
       WHEN 'hr' THEN 'hr_admin'
       WHEN 'manager' THEN 'manager'
       WHEN 'employee' THEN 'employee'
     END
WHERE u."tenantId" IS NOT NULL;

-- ───────────── Grants and row-level security (spec 23) ─────────────
-- Roles are deactivated, never deleted (no DELETE on RoleDefinition). Grants are replaced by delete + insert
-- and a revoked role assignment is a deleted UserRole row (the audit log keeps the history).
GRANT SELECT, INSERT, UPDATE ON "RoleDefinition" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON "RoleGrant" TO hrms_app, hrms_platform;
GRANT SELECT, INSERT, DELETE ON "UserRole" TO hrms_app, hrms_platform;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['RoleDefinition', 'RoleGrant', 'UserRole'] LOOP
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

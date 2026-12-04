-- Spec 27 — field-level protection and encryption (PLT-005; PRD §7 rule 1, §11, §13; AC-01/AC-02 hook).
-- Generated DDL (prisma migrate diff), then hand-edited for:
--   1. The new default field grants, copied into tenants that already exist, the same way role_model and
--      role_administration copied earlier defaults (a snapshot of apps/api/src/lib/role-templates.ts at
--      authoring time): payroll_admin gets salary + bank read/write at "all" (the PRD's one real default
--      holder); auditor gets salary/bank/statutory_id/medical/disciplinary read at "masked" (PRD "masked
--      unless granted"). super_admin/organization_admin/hr_admin get none — the PRD marks them "grantable
--      on request" for every field group, so they reach one only through a `FieldGrant` row, never a
--      template. Only the tenants' system roles are touched, and only where the grant is missing, so a
--      tenant that has already edited a template keeps its edit and the migration can be re-run.
--   2. Table grants for the two runtime roles (spec 23 grants per table, not by default privileges) and
--      row-level security in the exact shape spec 23 gave the other tenant tables.
--
-- ROLL-BACK (additive):
--   DROP TABLE "FieldGrant";  DROP TYPE "FieldGroup";
--   DELETE FROM "RoleGrant" WHERE "permission" LIKE 'field:%';

-- CreateEnum
CREATE TYPE "FieldGroup" AS ENUM ('salary', 'bank', 'statutory_id', 'medical', 'disciplinary');

-- CreateTable
CREATE TABLE "FieldGrant" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "group" "FieldGroup" NOT NULL,
    "reason" TEXT NOT NULL,
    "grantedBy" TEXT NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "FieldGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FieldGrant_tenantId_idx" ON "FieldGrant"("tenantId");

-- CreateIndex
CREATE INDEX "FieldGrant_userId_idx" ON "FieldGrant"("userId");

-- AddForeignKey
ALTER TABLE "FieldGrant" ADD CONSTRAINT "FieldGrant_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FieldGrant" ADD CONSTRAINT "FieldGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ───────────── Backfill ─────────────
-- The new default field grants, into every existing tenant's system roles.
INSERT INTO "RoleGrant" ("id", "tenantId", "roleId", "permission", "scope")
SELECT gen_random_uuid()::text, d."tenantId", d."id", g."permission", g."scope"::"GrantScope"
FROM "RoleDefinition" d
JOIN (VALUES
    ('payroll_admin', 'field:salary:read', 'all'),
    ('payroll_admin', 'field:salary:write', 'all'),
    ('payroll_admin', 'field:bank:read', 'all'),
    ('payroll_admin', 'field:bank:write', 'all'),
    ('auditor', 'field:salary:read', 'masked'),
    ('auditor', 'field:bank:read', 'masked'),
    ('auditor', 'field:statutory_id:read', 'masked'),
    ('auditor', 'field:medical:read', 'masked'),
    ('auditor', 'field:disciplinary:read', 'masked')
) AS g("code", "permission", "scope") ON g."code" = d."code"
WHERE d."isSystem" = true
  AND NOT EXISTS (
    SELECT 1 FROM "RoleGrant" existing WHERE existing."roleId" = d."id" AND existing."permission" = g."permission"
  );

-- ───────────── Grants and row-level security (spec 23) ─────────────
-- A grant is replaced (an edit) or left to lapse (expiresAt), never corrected by delete; access is granted or
-- renewed with a fresh row, matching RoleGrant/UserRole's shape, so no DELETE for either runtime role.
GRANT SELECT, INSERT, UPDATE ON "FieldGrant" TO hrms_app, hrms_platform;

DO $$
BEGIN
  ALTER TABLE "FieldGrant" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "FieldGrant" FORCE ROW LEVEL SECURITY;
  DROP POLICY IF EXISTS tenant_isolation ON "FieldGrant";
  CREATE POLICY tenant_isolation ON "FieldGrant" FOR ALL TO hrms_app
    USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
    WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));
END
$$;

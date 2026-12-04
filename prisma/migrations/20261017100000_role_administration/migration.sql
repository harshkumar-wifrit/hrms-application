-- Spec 26 — role administration (PLT-004; PRD §7 rules 2, 5, 6, 7).
--   1. AuditLog.reason: the required "why" of a permission change. Nullable — every older row, and every
--      action that does not ask for a reason, keeps NULL. (Spec 28 plans more audit columns; this one is
--      already here.)
--   2. The new default grants, copied into tenants that already exist, the same way the role_model migration
--      copied the first set (a snapshot of apps/api/src/lib/role-templates.ts at authoring time):
--        role:assign     → super_admin, organization_admin   (assigning roles is its own permission)
--        payroll:prepare → payroll_admin                      (a reserved key; the payroll module gives it routes)
--      Only the tenants' system roles are touched, and only where the grant is missing, so a tenant that has
--      already edited a template keeps its edit and the migration can be re-run.
--
-- ROLL-BACK (additive):
--   ALTER TABLE "AuditLog" DROP COLUMN "reason";
--   DELETE FROM "RoleGrant" WHERE "permission" IN ('role:assign', 'payroll:prepare');

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN "reason" TEXT;

INSERT INTO "RoleGrant" ("id", "tenantId", "roleId", "permission", "scope")
SELECT gen_random_uuid()::text, d."tenantId", d."id", g."permission", g."scope"::"GrantScope"
FROM "RoleDefinition" d
JOIN (VALUES
    ('super_admin', 'role:assign', 'all'),
    ('organization_admin', 'role:assign', 'all'),
    ('payroll_admin', 'payroll:prepare', 'all')
) AS g("code", "permission", "scope") ON g."code" = d."code"
WHERE d."isSystem" = true
  AND NOT EXISTS (
    SELECT 1 FROM "RoleGrant" existing WHERE existing."roleId" = d."id" AND existing."permission" = g."permission"
  );

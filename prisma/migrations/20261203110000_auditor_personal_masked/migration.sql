-- Spec 42 Phase 1, reconciliation D3a: the Auditor's personal profile is masked, not readable in full.
--
-- Role templates are copied into a tenant only when the tenant is created (lib/access/role-seed.ts), so a change to
-- lib/access/role-templates.ts alone reaches new tenants and never the existing ones. This migration brings the
-- existing tenants' system Auditor role in line with the template.
--
-- Scope of the change, deliberately narrow:
--   - only the `auditor` role that the platform created (`isSystem = true`), and only its `employee:read-personal` grant;
--   - only when that grant is exactly `all`, the value the template used to give. Any other value an administrator set is kept;
--   - custom roles, including any cloned from Auditor (`basedOn = 'auditor'`), are NOT changed. Their grants were chosen
--     by an administrator, so changing them is an owner decision: see the list the verification report produces.
--   - no role assignment (UserRole) and no other grant is touched.
--
-- Idempotent: a second run finds no `all` grant left to change. Additive in effect (it lowers one grant); the
-- down-migration is to set the same rows back to `all`, but only do that deliberately: it re-opens the personal profile.
--
-- BEGIN auditor-personal-mask
UPDATE "RoleGrant" AS g
SET "scope" = 'masked'
FROM "RoleDefinition" AS r
WHERE g."roleId" = r."id"
  AND g."tenantId" = r."tenantId"
  AND r."code" = 'auditor'
  AND r."isSystem" = true
  AND g."permission" = 'employee:read-personal'
  AND g."scope" = 'all';
-- END auditor-personal-mask

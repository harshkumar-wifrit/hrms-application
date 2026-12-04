-- Spec 39 (PRD §6.2, §7): HR Admin may configure approval chains. The role template gains `approval:configure` (role-templates.ts);
-- this back-fills the grant into every existing tenant's system HR Admin role, only where it is missing. Additive and
-- re-runnable: nothing is removed, and a grant a tenant already holds (or removed on a custom clone) is not duplicated.
INSERT INTO "RoleGrant" ("id", "tenantId", "roleId", "permission", "scope")
SELECT gen_random_uuid()::text, d."tenantId", d."id", 'approval:configure', 'all'::"GrantScope"
FROM "RoleDefinition" d
WHERE d."code" = 'hr_admin'
  AND d."isSystem" = true
  AND NOT EXISTS (
    SELECT 1 FROM "RoleGrant" existing WHERE existing."roleId" = d."id" AND existing."permission" = 'approval:configure'
  );

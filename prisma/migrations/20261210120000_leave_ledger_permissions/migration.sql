-- Add default grants to system templates only. Existing tenant custom grants are preserved.
INSERT INTO "RoleGrant" ("id", "tenantId", "roleId", "permission", "scope")
SELECT gen_random_uuid()::text,
       d."tenantId", d."id", g.permission, g.scope::"GrantScope"
FROM "RoleDefinition" d
JOIN (VALUES
  ('super_admin', 'leave:read', 'all'),
  ('organization_admin', 'leave:read', 'all'),
  ('organization_admin', 'leave:adjust', 'all'),
  ('hr_admin', 'leave:read', 'all'),
  ('hr_admin', 'leave:adjust', 'all'),
  ('hr_executive', 'leave:read', 'department'),
  ('hr_executive', 'leave:adjust', 'department'),
  ('department_head', 'leave:read', 'department'),
  ('manager', 'leave:read', 'team'),
  ('team_lead', 'leave:read', 'team'),
  ('employee', 'leave:read', 'self'),
  ('payroll_admin', 'leave:read', 'self'),
  ('finance_executive', 'leave:read', 'self'),
  ('recruiter', 'leave:read', 'self'),
  ('it_asset_manager', 'leave:read', 'self'),
  ('auditor', 'leave:read', 'all')
) AS g(code, permission, scope) ON g.code = d."code"
WHERE d."isSystem" = true
  AND NOT EXISTS (
    SELECT 1 FROM "RoleGrant" existing
    WHERE existing."roleId" = d."id" AND existing."permission" = g.permission
  );

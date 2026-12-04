-- Spec 23 — row-level security: tenant isolation enforced by Postgres, not only by the Prisma extension.
-- PRD D-3, AC-01 (decision PRD-4). Hand-written: Prisma cannot express roles, grants or policies.
--
-- ROLES (the schema owner is the role that runs this migration and owns every table; on Neon that is
-- `neondb_owner`, which also carries BYPASSRLS — which is exactly why the runtime must NOT use it):
--   hrms_app       runtime role for tenant requests. NOBYPASSRLS, not a table owner. Row-level security
--                  applies; with `app.tenant_id` unset it matches no rows.
--   hrms_platform  runtime role for code that legitimately crosses tenants (login, /admin/*, /iclock/*,
--                  workers, seed). BYPASSRLS, but still no DDL and no write access to _prisma_migrations.
-- Both are created LOGIN with no password. `npm run db:provision-roles` sets each password from the
-- password in DATABASE_URL / DATABASE_URL_PLATFORM, so no secret is ever committed.
--
-- MECHANISM: every tenant statement runs in a transaction that first executes
--   SELECT set_config('app.tenant_id', '<tenantId>', true)
-- (transaction-local, so it cannot leak across Neon's pooled connections). Policies compare
-- "tenantId" with NULLIF(current_setting('app.tenant_id', true), ''): unset, empty or NULL never equals
-- a tenantId, so a missing setting returns NO rows (never "all") and writes fail WITH CHECK.
--
-- ROLL-BACK (data is untouched either way): for each table below
--   ALTER TABLE "<t>" NO FORCE ROW LEVEL SECURITY;  ALTER TABLE "<t>" DISABLE ROW LEVEL SECURITY;
-- then point DATABASE_URL back at an owner connection. Roles can stay or be dropped
-- (REVOKE ALL ... ; DROP ROLE hrms_app, hrms_platform).
--
-- Re-runnable: roles are created only when absent, grants start from a clean REVOKE, policies are
-- dropped before they are created.

-- ───────────── Roles ─────────────

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_app') THEN
    CREATE ROLE hrms_app LOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hrms_platform') THEN
    CREATE ROLE hrms_platform LOGIN BYPASSRLS;
  END IF;
END
$$;

-- Asserted every run, so a role that already existed with the wrong BYPASSRLS is corrected. (SUPERUSER,
-- CREATEDB and CREATEROLE are left alone: they default to off, and a non-superuser owner such as Neon's
-- cannot ALTER the SUPERUSER attribute at all, even to the value it already has.)
ALTER ROLE hrms_app NOBYPASSRLS;
ALTER ROLE hrms_platform BYPASSRLS;

-- ───────────── Grants ─────────────

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM hrms_app, hrms_platform;
GRANT USAGE ON SCHEMA public TO hrms_app, hrms_platform;

-- hrms_app: read/write the tenant's own tables...
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "User", "Employee", "Department", "Designation", "DeviceUserMap",
  "AttendanceDay", "Shift", "LeaveRequest", "LeaveBalance"
  TO hrms_app;
-- ...append-only ledgers: no UPDATE, no DELETE, whatever the policy says...
GRANT SELECT, INSERT ON "PunchLog", "AuditLog" TO hrms_app;
-- ...its own company row and the sessions of its own users (disabling a user revokes their tokens)...
GRANT SELECT, UPDATE ON "Tenant", "RefreshToken" TO hrms_app;
-- ...and read-only views of what the platform owns: its subscriptions, devices, invoices, the module catalogue.
GRANT SELECT ON "TenantModule", "Device", "Invoice", "Module" TO hrms_app;
-- Not granted at all: "UnknownSnHandshake", "_prisma_migrations".

-- hrms_platform: everything the platform paths use; the two ledgers stay append-only for it too.
GRANT SELECT, INSERT, UPDATE, DELETE ON
  "Tenant", "Module", "TenantModule", "Device", "UnknownSnHandshake", "Invoice",
  "User", "RefreshToken", "Employee", "Department", "Designation", "DeviceUserMap",
  "AttendanceDay", "Shift", "LeaveRequest", "LeaveBalance"
  TO hrms_platform;
GRANT SELECT, INSERT ON "PunchLog", "AuditLog" TO hrms_platform;

-- ───────────── Policies ─────────────

-- Tables with a "tenantId" column that tenants read AND write.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'User', 'Employee', 'Department', 'Designation', 'DeviceUserMap', 'PunchLog',
    'AttendanceDay', 'Shift', 'LeaveRequest', 'LeaveBalance', 'AuditLog'
  ] LOOP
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
-- "AuditLog" rows with a NULL "tenantId" (platform actions) never equal the setting: invisible to hrms_app.
-- "User" rows with a NULL "tenantId" (platform admins) likewise.

-- Tables with a "tenantId" column that tenants may only READ (only hrms_platform writes them).
-- The policy is FOR SELECT, and hrms_app holds no write grant.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['TenantModule', 'Device', 'Invoice'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I FOR SELECT TO hrms_app '
      || 'USING ("tenantId" = NULLIF(current_setting(''app.tenant_id'', true), ''''))',
      t
    );
  END LOOP;
END
$$;

-- "Tenant" has no tenantId: the row's own id is the tenant. A tenant reads and edits only its own row.
ALTER TABLE "Tenant" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Tenant" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "Tenant";
CREATE POLICY tenant_isolation ON "Tenant" FOR ALL TO hrms_app
  USING ("id" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("id" = NULLIF(current_setting('app.tenant_id', true), ''));

-- "RefreshToken" has no tenantId either: a token belongs to a tenant through its user.
ALTER TABLE "RefreshToken" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "RefreshToken" FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON "RefreshToken";
CREATE POLICY tenant_isolation ON "RefreshToken" FOR ALL TO hrms_app
  USING (EXISTS (
    SELECT 1 FROM "User" u
    WHERE u."id" = "RefreshToken"."userId"
      AND u."tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM "User" u
    WHERE u."id" = "RefreshToken"."userId"
      AND u."tenantId" = NULLIF(current_setting('app.tenant_id', true), '')
  ));

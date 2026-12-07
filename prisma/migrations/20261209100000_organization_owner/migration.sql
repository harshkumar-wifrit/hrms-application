-- Organization owner (decision OWN-1). The company's initial Super Admin is its owner, and the owner is a LOGIN, not an
-- employee. Ownership is recorded explicitly so that holding the `super_admin` role — which the owner may give to others —
-- never makes someone the owner, and no role edit, revoke or individual override can take ownership away.
--
-- Additive only:
--   1. Two nullable columns on "Tenant": "ownerUserId" (the owner's login) and "legacyOwnerEmployeeId" (the employee
--      record an older tenant created for its owner, kept for history but outside the workforce). Unique, restrict FKs.
--   2. A trigger that refuses any change of either column from the runtime tenant role (hrms_app) — so no tenant API,
--      whatever its permission, can move ownership — and, for every role, refuses an owner or legacy record that
--      belongs to another tenant.
--   3. A trigger that refuses linking the owner's login to an employee record (an existing legacy link may only be
--      removed).
--   4. A data step for tenants created before this change (see below). Nothing is deleted; no trigger is disabled.
--
-- Note: `prisma migrate diff` also proposes dropping "Task_ownerUserIds_idx" (a hand-written index of spec 46). That is
-- unrelated and deliberately left out.
--
-- Rollback: DROP TRIGGER "Tenant_ownership_guard" ON "Tenant"; DROP FUNCTION tenant_ownership_guard();
--           DROP TRIGGER "User_owner_employee_link_guard" ON "User"; DROP FUNCTION user_owner_employee_link_guard();
--           ALTER TABLE "Tenant" DROP CONSTRAINT "Tenant_ownerUserId_fkey", DROP CONSTRAINT "Tenant_legacyOwnerEmployeeId_fkey";
--           DROP INDEX "Tenant_ownerUserId_key"; DROP INDEX "Tenant_legacyOwnerEmployeeId_key";
--           ALTER TABLE "Tenant" DROP COLUMN "ownerUserId", DROP COLUMN "legacyOwnerEmployeeId";
--           (The data step's audit rows are append-only and stay; an unlinked login can be re-linked by the owner role.)

-- 1. Columns ---------------------------------------------------------------------------------------------------------
ALTER TABLE "Tenant" ADD COLUMN "legacyOwnerEmployeeId" TEXT,
ADD COLUMN "ownerUserId" TEXT;

CREATE UNIQUE INDEX "Tenant_ownerUserId_key" ON "Tenant"("ownerUserId");
CREATE UNIQUE INDEX "Tenant_legacyOwnerEmployeeId_key" ON "Tenant"("legacyOwnerEmployeeId");

ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_legacyOwnerEmployeeId_fkey" FOREIGN KEY ("legacyOwnerEmployeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- 2. Ownership guard -------------------------------------------------------------------------------------------------
-- Runs as the caller. hrms_app is the role every tenant request runs as (spec 23); hrms_platform (tenant creation) and
-- the schema owner (migrations) may set the columns, but never to a login or record of another tenant.
CREATE FUNCTION tenant_ownership_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND current_user = 'hrms_app' AND (
       OLD."ownerUserId" IS DISTINCT FROM NEW."ownerUserId"
    OR OLD."legacyOwnerEmployeeId" IS DISTINCT FROM NEW."legacyOwnerEmployeeId") THEN
    RAISE EXCEPTION 'Tenant_ownership_is_not_changeable'
      USING ERRCODE = '42501', DETAIL = 'The organization owner cannot be changed through tenant administration.';
  END IF;
  IF NEW."ownerUserId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "User" WHERE "id" = NEW."ownerUserId" AND "tenantId" = NEW."id") THEN
    RAISE EXCEPTION 'Tenant_owner_must_belong_to_tenant' USING ERRCODE = '23514';
  END IF;
  IF NEW."legacyOwnerEmployeeId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "Employee" WHERE "id" = NEW."legacyOwnerEmployeeId" AND "tenantId" = NEW."id") THEN
    RAISE EXCEPTION 'Tenant_legacy_owner_record_must_belong_to_tenant' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "Tenant_ownership_guard"
  BEFORE INSERT OR UPDATE OF "ownerUserId", "legacyOwnerEmployeeId" ON "Tenant"
  FOR EACH ROW EXECUTE FUNCTION tenant_ownership_guard();

-- 3. The owner is never linked to an employee record ------------------------------------------------------------------
-- Setting or changing the link of the owner's login is refused for every role; removing a legacy link is allowed.
CREATE FUNCTION user_owner_employee_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."employeeId" IS NOT NULL AND EXISTS (SELECT 1 FROM "Tenant" WHERE "ownerUserId" = NEW."id") THEN
    RAISE EXCEPTION 'User_owner_cannot_be_linked_to_employee'
      USING ERRCODE = '23514', DETAIL = 'The organization owner is not an employee.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "User_owner_employee_link_guard"
  BEFORE UPDATE OF "employeeId" ON "User"
  FOR EACH ROW
  WHEN (OLD."employeeId" IS DISTINCT FROM NEW."employeeId")
  EXECUTE FUNCTION user_owner_employee_link_guard();

-- 4. Existing tenants ------------------------------------------------------------------------------------------------
-- Before OWN-1, `createTenant()` made the owner an Employee (code ADMIN-0001), linked their login to it and gave the
-- login the Super Admin role. The owner is identified only when EVERY one of these holds, and exactly one login
-- matches in the tenant — never from the employee code, the role or the email alone:
--   a. the tenant has a `tenant.create` audit row (it was created through the platform, not seeded);
--   b. the login's primary role label is `tenant_admin`;
--   c. the login holds the tenant's `super_admin` role, granted by the platform admin who created the tenant;
--   d. the login is linked to the tenant's ADMIN-0001 employee record;
--   e. that record's `join` employment event was recorded by the same platform admin.
-- A tenant where this does not resolve to exactly one login is left without an owner and named in a NOTICE, for a
-- person to decide; nothing is guessed. (A seeded demo tenant has no `tenant.create` row; its seed sets the owner.)
--
-- For each identified owner: the tenant records the owner and the legacy record; the login gets the employee's name as
-- its own name (it had none); and the link to the legacy record is REMOVED only when nothing else depends on that
-- record as a person — nobody reports to it, it heads no department, it requested no approval and it has no resignation,
-- profile change, document, shift, roster override, joining or module task. Otherwise the link is kept (so existing
-- manager approvals keep reaching the owner) and the record is still excluded from the workforce; a NOTICE says why.
-- Every change writes an audit row with the system as actor.
DO $$
DECLARE
  t RECORD;
  candidate_count INT;
  owner_user TEXT;
  owner_employee TEXT;
  owner_name TEXT;
  dependents TEXT[];
BEGIN
  FOR t IN
    SELECT tn."id", tn."slug", a."actorUserId" AS creator
    FROM "Tenant" tn
    JOIN LATERAL (
      SELECT "actorUserId" FROM "AuditLog"
      WHERE "action" = 'tenant.create' AND "recordType" = 'Tenant' AND "recordId" = tn."id"
      ORDER BY "createdAt" LIMIT 1
    ) a ON TRUE
    WHERE tn."ownerUserId" IS NULL
  LOOP
    SELECT count(*), min(u."id"), min(e."id"), min(e."name")
      INTO candidate_count, owner_user, owner_employee, owner_name
    FROM "User" u
    JOIN "Employee" e ON e."id" = u."employeeId" AND e."tenantId" = t."id" AND e."code" = 'ADMIN-0001'
    WHERE u."tenantId" = t."id"
      AND u."role" = 'tenant_admin'
      AND EXISTS (
        SELECT 1 FROM "UserRole" ur JOIN "RoleDefinition" r ON r."id" = ur."roleId"
        WHERE ur."userId" = u."id" AND r."tenantId" = t."id" AND r."code" = 'super_admin' AND ur."grantedBy" = t.creator)
      AND EXISTS (
        SELECT 1 FROM "EmploymentEvent" ev
        WHERE ev."employeeId" = e."id" AND ev."type" = 'join' AND ev."createdBy" = t.creator);

    IF candidate_count <> 1 THEN
      RAISE NOTICE 'OWN-1: tenant % (%) — owner not identified (% matching logins); left without an owner for review', t."slug", t."id", candidate_count;
      CONTINUE;
    END IF;

    UPDATE "Tenant" SET "ownerUserId" = owner_user, "legacyOwnerEmployeeId" = owner_employee WHERE "id" = t."id";
    UPDATE "User" SET "name" = owner_name WHERE "id" = owner_user AND "name" IS NULL;

    INSERT INTO "AuditLog" ("id", "tenantId", "actorUserId", "action", "recordType", "recordId", "diff", "reason", "source")
    VALUES (gen_random_uuid()::text, t."id", 'system', 'tenant.owner_established', 'Tenant', t."id",
      jsonb_build_object(
        'ownerUserId', jsonb_build_object('from', NULL, 'to', owner_user),
        'legacyOwnerEmployeeId', jsonb_build_object('from', NULL, 'to', owner_employee)),
      'OWN-1: the initial Super Admin created with the tenant is its owner; the owner is not an employee', 'system');

    dependents := ARRAY[]::TEXT[];
    IF EXISTS (SELECT 1 FROM "ReportingLine" WHERE "managerEmployeeId" = owner_employee)
       OR EXISTS (SELECT 1 FROM "Employee" WHERE "managerId" = owner_employee) THEN dependents := array_append(dependents, 'reporting manager'); END IF;
    IF EXISTS (SELECT 1 FROM "Department" WHERE "headEmployeeId" = owner_employee) THEN dependents := array_append(dependents, 'department head'); END IF;
    IF EXISTS (SELECT 1 FROM "ApprovalRequest" WHERE "requesterEmployeeId" = owner_employee) THEN dependents := array_append(dependents, 'approval requester'); END IF;
    IF EXISTS (SELECT 1 FROM "Resignation" WHERE "employeeId" = owner_employee) THEN dependents := array_append(dependents, 'resignation'); END IF;
    IF EXISTS (SELECT 1 FROM "ProfileChange" WHERE "employeeId" = owner_employee) THEN dependents := array_append(dependents, 'profile change'); END IF;
    IF EXISTS (SELECT 1 FROM "Document" WHERE "employeeId" = owner_employee) THEN dependents := array_append(dependents, 'documents'); END IF;
    IF EXISTS (SELECT 1 FROM "ShiftAssignment" WHERE "employeeId" = owner_employee)
       OR EXISTS (SELECT 1 FROM "RosterOverride" WHERE "employeeId" = owner_employee) THEN dependents := array_append(dependents, 'shift or roster'); END IF;
    IF EXISTS (SELECT 1 FROM "EmployeeJoining" WHERE "employeeId" = owner_employee)
       OR EXISTS (SELECT 1 FROM "Task" WHERE "subjectEmployeeId" = owner_employee) THEN dependents := array_append(dependents, 'onboarding'); END IF;
    IF EXISTS (SELECT 1 FROM "UserPermissionOverride" WHERE "userId" = owner_user AND "effect" = 'allow'
               AND "scope" IN ('team', 'self') AND "revokedAt" IS NULL) THEN dependents := array_append(dependents, 'team or self permission'); END IF;

    IF cardinality(dependents) = 0 THEN
      UPDATE "User" SET "employeeId" = NULL WHERE "id" = owner_user;
      INSERT INTO "AuditLog" ("id", "tenantId", "actorUserId", "action", "recordType", "recordId", "diff", "reason", "source")
      VALUES (gen_random_uuid()::text, t."id", 'system', 'user.employee_unlink', 'User', owner_user,
        jsonb_build_object('employeeId', jsonb_build_object('from', owner_employee, 'to', NULL)),
        'OWN-1: the organization owner is not an employee; the legacy record is kept for history', 'system');
      RAISE NOTICE 'OWN-1: tenant % — owner % established, legacy record % unlinked', t."slug", owner_user, owner_employee;
    ELSE
      RAISE NOTICE 'OWN-1: tenant % — owner % established; legacy record % kept linked (needs a decision): %',
        t."slug", owner_user, owner_employee, array_to_string(dependents, ', ');
    END IF;
  END LOOP;
END;
$$;

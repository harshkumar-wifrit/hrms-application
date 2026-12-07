-- Spec 78 (RBAC-OVR-1) security close-out: an individual Allow at Team or Self can never move to another employee.
--
-- A Team Allow reaches the live reporting chain of the login's linked employee, and a Self Allow reaches that employee
-- alone (`buildAccess` reads `User.employeeId` on every request). The administrator who granted one was checked against
-- the employee linked AT THAT TIME (spec 78 §8.2: Self needs the actor to reach that employee; Team needs scope `all`).
-- If the link later changed — re-linked to someone else, or set on a login that had none — the same row would silently
-- start applying to a different person, whom the granting administrator was never checked against.
--
-- No application path changes an existing login's employee link today (it is set only at invite), so this refuses the
-- change at the database for every role and every path, including the `ON DELETE SET NULL` action of the
-- "User_employeeId_fkey" foreign key: while the login holds an ACTIVE Team or Self Allow, its employee link cannot change.
-- A future re-linking feature must first end those rows through the override service (audited, user notified) — the
-- spec 78 §10 revalidation rule "Allow at team/self but the user has no employee record → revoke".
--
-- Additive only: one function and one trigger. No table, column, index, grant or policy changes; `schema.prisma` is
-- unchanged. The function runs as the caller: for the runtime roles the tenant policy shows it the login's own tenant
-- rows (a tenant transaction sets app.tenant_id, and hrms_platform bypasses row-level security).
--
-- Rollback: DROP TRIGGER "User_employee_link_override_guard" ON "User"; DROP FUNCTION user_employee_link_override_guard();

CREATE FUNCTION user_employee_link_override_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "UserPermissionOverride"
    WHERE "tenantId" = OLD."tenantId"
      AND "userId" = OLD."id"
      AND "effect" = 'allow'
      AND "scope" IN ('team', 'self')
      AND "revokedAt" IS NULL
  ) THEN
    RAISE EXCEPTION 'User_employee_link_has_team_or_self_override'
      USING ERRCODE = '23514',
            DETAIL = 'End the user''s individual Team and Self permissions before changing their employee link.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "User_employee_link_override_guard"
  BEFORE UPDATE OF "employeeId" ON "User"
  FOR EACH ROW
  WHEN (OLD."employeeId" IS DISTINCT FROM NEW."employeeId")
  EXECUTE FUNCTION user_employee_link_override_guard();

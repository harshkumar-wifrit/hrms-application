-- Tenant timezone synchronisation (2026-12-09 consistency audit, section 15).
--
-- A company's job schedules are created in the company's timezone. Changing the company timezone must move the schedules
-- that inherited it, in the same transaction as the company update. The runtime role `hrms_app` could only SELECT
-- JobSchedule, so the update was impossible from the tenant side.
--
-- This grants UPDATE on the `timezone` column ONLY, to the runtime role, and only on the caller's own tenant rows (RLS).
-- `cron`, `enabled`, `type` and `lastRunAt` stay out of reach of the runtime role. The application writes `timezone` only
-- for schedules whose current timezone equals the company's previous timezone; a schedule with its own zone is untouched.

GRANT UPDATE ("timezone") ON "JobSchedule" TO hrms_app;

DROP POLICY IF EXISTS tenant_timezone_update ON "JobSchedule";
CREATE POLICY tenant_timezone_update ON "JobSchedule" FOR UPDATE TO hrms_app
  USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.tenant_id', true), ''));

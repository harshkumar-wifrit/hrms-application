-- Attendance lifecycle: the automatic clock-out schedule for every existing company (the back-fill every per-tenant job
-- schedule has had since spec 29). New companies receive it from `systemJobSchedules` when they are created, and
-- `npm run tenants:reconcile -- --tenant=<slug>` reports and adds it for a single company, from the same definition.
--
-- Additive and idempotent: a company that already has a schedule of this type, enabled or disabled, with the standard or its
-- own cron or timezone, is left exactly as it is, so a second run (or a later reconciliation) adds nothing. No module
-- subscription is touched: the job belongs to the attendance module, so the worker skips it while that module is not usable.
--
-- Registering the schedule enables no closure by itself. The job closes only a session whose Clock In recorded an automatic
-- clock-out deadline, which happens only where the attendance rules policy or the shift configures Automatic Clock Out.
-- Legacy policies and shifts that leave it empty record no deadline, so their sessions are never closed.
INSERT INTO "JobSchedule" ("id", "tenantId", "type", "cron", "timezone", "enabled", "createdAt")
SELECT gen_random_uuid()::text, t."id", 'attendance.auto-clock-out', '*/5 * * * *', t."timezone", true, CURRENT_TIMESTAMP
FROM "Tenant" t
WHERE NOT EXISTS (SELECT 1 FROM "JobSchedule" j WHERE j."tenantId" = t."id" AND j."type" = 'attendance.auto-clock-out');

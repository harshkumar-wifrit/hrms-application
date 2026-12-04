# Spec 46 migration runbook — `20261204100000_onboarding_tasks`

**Status (2026-12-03): reviewed; NOT applied to `hrms_dev`, the Neon test branch or production.** Applying it needs explicit authorisation per environment.

## What it does (review summary)

| Area | Finding |
|---|---|
| Ordering | Last migration (after `20261203130000_employee_onboarding_fields`); `prisma migrate status` on `hrms_dev` shows it as the only pending one. Depends only on tables from earlier migrations (`Employee`, `Tenant`, `RoleDefinition`, `RoleGrant`, `EmploymentEvent`, `JobSchedule`). |
| Shape | Additive: 6 enums, 6 tables, 2 `Employee` columns (nullable / defaulted), 1 `Tenant` column (default 30, CHECK 0–365). No existing row is updated or deleted. |
| RLS | `ENABLE` + `FORCE` on all six tables, the standard `tenant_isolation` policy for `hrms_app` (USING and WITH CHECK on `app.tenant_id`). `hrms_platform` gets SELECT only. Covered by `rls.int.test.ts` and the isolation sweep. |
| Grants | `hrms_app`: SELECT/INSERT/UPDATE on all six; DELETE only on `OnboardingTemplateVersion` (drafts). Tasks, bundles, joinings and form items are never deleted. |
| Published-template immutability | Trigger `onboarding_template_version_guard` for `hrms_app`/`hrms_platform`: inserts are drafts; only drafts may be deleted; a published version may only become `superseded` with nothing else changed; a superseded one never changes. The schema owner is not restricted (migrations need it) — same as other guards that are not append-only logs. Plus partial unique indexes: one draft and one published version per template, one live template per match target. |
| Back-fill 1 — role grants | INSERT-only into **system** roles where the permission is missing: `onboarding:configure` → super_admin, hr_admin; `onboarding:manage` → hr_admin, organization_admin (all), hr_executive (department). Matches `role-templates.ts` and `prd-matrix.fixture.ts`. Custom roles untouched. Re-runnable. |
| Back-fill 2 — pending joinings | One pending `EmployeeJoining` per active employee with a `join` event after today on the tenant's clock and no joining yet. **Gap:** it does not create that joiner's form tasks or a `joining.open` audit row (the create path does). The form itself works without them (it reads the catalogue, not the tasks). Touches 0 employees on `hrms_dev` today; re-check the count right before applying anywhere else (query below). |
| Back-fill 3 — schedules | One `onboarding.task-scan` schedule per tenant, 00:25 in the tenant's zone. Re-runnable. |
| IDs | Back-fill rows use `gen_random_uuid()` (Postgres 13+); application rows use cuid. Both are TEXT. |

## Before applying (any environment)

1. **Authorisation** for that environment, recorded in `spec-46-progress.md`.
2. **Back-fill 2 count** (read-only, as the owner connection):
   ```sql
   SELECT count(*) FROM "Employee" e JOIN "Tenant" t ON t."id" = e."tenantId"
   WHERE e."status" = 'active'
     AND EXISTS (SELECT 1 FROM "EmploymentEvent" ev WHERE ev."employeeId" = e."id" AND ev."type" = 'join'
                 AND ev."effectiveDate" > (CURRENT_TIMESTAMP AT TIME ZONE t."timezone")::date);
   ```
   If it is not 0, those joiners get a pending joining but no form tasks; HR should open each in Core HR → Onboarding after the migration (owner decision whether to add the tasks in a follow-up).
3. **Backup you can restore** (below). Do not skip it: there is no destructive roll-back script.

## Backup and restore

### Local `hrms_dev` (embedded Postgres 18, data in `apps/api/.dev-db/`)

The embedded binary has no `pg_dump`, so the backup is a cold copy of the data directory. Postgres is consistent on disk only when stopped.

```sh
# Backup
npm run db:local -- stop
mkdir -p ../hrms-db-backups      # OUTSIDE the repository: a copy inside it would not be gitignored
cp -r apps/api/.dev-db "../hrms-db-backups/dev-db-<yyyymmdd-hhmm>"
npm run db:local -- start

# Apply (only when authorised)
npm run db:migrate          # or: prisma migrate deploy

# Restore, if needed
npm run db:local -- stop
mv apps/api/.dev-db "../hrms-db-backups/dev-db-failed-<yyyymmdd-hhmm>"
cp -r "../hrms-db-backups/dev-db-<yyyymmdd-hhmm>" apps/api/.dev-db
npm run db:local -- start
npx prisma migrate status   # the migration shows as pending again
```

Stopping the database interrupts the running dev servers; restart them after. The procedure was exercised on a throwaway embedded instance (see `spec-46-progress.md`, "Restore drill").

### Neon (test branch, production)

Create a Neon branch (or note the point-in-time restore timestamp) immediately before `prisma migrate deploy`. Restore = reset the branch to that point / promote the backup branch. Record the branch name or timestamp in the release notes.

## After applying: recovery without restoring

Prefer rolling the **code** back and keeping the schema:

- Older code never reads the new tables or columns; the new columns have defaults, so older inserts still work.
- An `onboarding:*` `RoleGrant` that the older code does not know is inert (`loadAccess` reads grants as plain strings; no route checks them).
- To stop the scan: `UPDATE "JobSchedule" SET "enabled" = false WHERE "type" = 'onboarding.task-scan';`
- Note: older code has no pre-joining gate, so pre-joiners would get normal employee access until the code returns.

**Never:**
- `DELETE FROM "RoleGrant" WHERE "permission" IN ('onboarding:configure', 'onboarding:manage')` — once the migration is live a tenant may grant these to its own roles, and those rows are tenant data.
- Edit or delete `_prisma_migrations` rows by hand. A schema fix is a new forward migration.
- Drop the tables while tenants have joinings or tasks in them; restore the backup instead.

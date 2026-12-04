# Spec 40 migration verification — 26 Nov 2026

The `20261124100000_self_service_profile_changes` migration was applied to a fresh isolated embedded PostgreSQL test database through `npm run test:integration`. The full suite passed (24 files, 1,065 tests; 31 existing todo). No existing development or production database was changed.

- The Prisma schema validates and the generated client builds. `ProfileChange` has tenant and employee foreign keys; employee deletion is restricted. The requester ID is retained as history and matched to the caller by the service.
- Tenant scoping includes `ProfileChange`; PostgreSQL RLS is enabled and forced with the `app.tenant_id` policy. The isolation and RLS test sweeps include the new table.
- The partial unique index permits one open change per employee, kind and statutory type. It uses `NULLS NOT DISTINCT` to make non-statutory kinds unique without an enum-to-text cast. PostgreSQL 15 or later is required; the embedded server used PostgreSQL 18.
- The index, table grants, enum additions and audit record registry were exercised by migration, isolation and request workflow tests. Existing employee rows are not updated by the migration.
- An initial index expression failed because the enum-to-text cast is not immutable. Its disposable test database was moved to `.test-db.failed-migration-20261126`; a fresh test database received the corrected migration.

Recovery: this is an additive migration. If a deployment fails before the migration commits, repair the migration or apply a follow-up migration, then retry against a backup or isolated copy. Do not drop `ProfileChange` or remove enum values from a database containing requests; preserve its rows and use a forward migration.

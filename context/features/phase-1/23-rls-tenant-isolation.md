# Row-Level Security — Database-Enforced Tenant Isolation

## Overview

Decision PRD-4: tenant isolation is enforced **by Postgres**, not only by the Prisma extension. Today a forgotten `tenantPrisma` (or one raw query) leaks across tenants; with RLS the database itself returns nothing. This is the PRD's D-3 ("tenant identifier enforced in the data layer, not only application code") and a P0 security requirement.

**Implements:** PRD D-3, §11 "Multi-tenancy", §13 "Multi-tenant isolation", AC-01.
**Depends on:** 22 (the harness proves it)

## Requirements

### Database roles

- `hrms_owner` — owns the schema, runs migrations only (today's connection).
- `hrms_app` — runtime role for tenant requests. **No `BYPASSRLS`, not a table owner.** Granted `SELECT/INSERT/UPDATE/DELETE` on tables, with `UPDATE/DELETE` revoked on `AuditLog` and `PunchLog`.
- `hrms_platform` — runtime role for code that legitimately crosses tenants: login (finds a user by email), `/admin/*`, `/iclock/*`, background workers, seed. `BYPASSRLS`, limited to the tables those paths use.
- **Verify first** (Neon): the default role may already carry `BYPASSRLS`; create the new roles explicitly and confirm with `SELECT rolbypassrls FROM pg_roles`.

### Policies

- `ALTER TABLE … ENABLE ROW LEVEL SECURITY; … FORCE ROW LEVEL SECURITY;` on every table with a `tenantId`: `User, Employee, Department, Designation, DeviceUserMap, PunchLog, AttendanceDay, Shift, LeaveRequest, LeaveBalance, AuditLog` plus the read side of `TenantModule`, `Device`, `Invoice` (tenants may read their own, only `hrms_platform` writes).
- Policy: `USING (tenantId = current_setting('app.tenant_id', true))`; `WITH CHECK` the same. A missing setting matches **no rows** (never "all").
- `AuditLog` rows with `tenantId IS NULL` (platform actions) are invisible to `hrms_app`.

### Application wiring

- Two clients: `tenantPrisma` (connects as `hrms_app`) and `platformPrisma` (connects as `hrms_platform`). The current plain `prisma` export is renamed to `platformPrisma` so every use is a deliberate choice. ESLint `no-restricted-imports`: `platformPrisma` may not be imported from tenant modules (`core-hr`, `settings`, future attendance…).
- Every statement run through `tenantPrisma` is preceded, **in the same transaction**, by `SELECT set_config('app.tenant_id', $1, true)` (`SET LOCAL` semantics, safe with Neon's pooled connection because it never outlives the transaction). Implementation: the existing query extension wraps each operation in a batch `$transaction([set_config, query])`; a helper `tenantTransaction(fn)` sets it once at the start of an interactive transaction (writes + `writeAudit`). All current `tenantPrisma.$transaction()` calls move to the helper.
- `withTenant` still sets the AsyncLocalStorage context; RLS is the second wall, the extension stays as the first (defence in depth, and a clearer error).
- **Spike first (timebox one session):** confirm `$transaction([set_config, query])` works under `@prisma/adapter-pg` against the Neon pooler and measure the added latency. If it does not, fall back to an interactive transaction per request in `withTenant`. Record the outcome in `decisions-made.md`.

### Migration safety

- The migration creates roles/policies idempotently; passwords come from env (`DATABASE_URL`, `DATABASE_URL_PLATFORM`, `DATABASE_URL_OWNER`), never committed. `.env.example` documents all three.
- Existing data is untouched. Roll-back is documented: `ALTER TABLE … DISABLE ROW LEVEL SECURITY`.

## Notes

- Platform Admin still must not reach tenant HR data. `platformPrisma` can technically read it, so the guarantee stays in code: lint rule + the platform routes' narrow selects (counts only, spec 9/10). RLS does not weaken it; it only adds the tenant wall.
- `coding-standards.md` checklist for new tenant models gains a fifth item: "RLS enabled + policy + an isolation test".

## Testing

1. With `hrms_app`, a raw `SELECT * FROM "Employee"` **without** `set_config` returns zero rows
2. With `set_config` = tenant A, raw SQL `WHERE "tenantId" = 'B'` returns zero rows, and an `UPDATE`/`DELETE` of B's row affects 0 rows
3. An `INSERT` for tenant B while the setting is A fails the `WITH CHECK`
4. Remove the Prisma extension for one query on purpose → the DB still returns nothing for another tenant (the point of this spec)
5. `hrms_app` cannot `UPDATE`/`DELETE` `AuditLog` or `PunchLog`
6. Login, tenants list, devices, `/iclock` path, seed and workers still work through `platformPrisma`
7. Importing `platformPrisma` from `modules/core-hr` fails lint
8. The spec-22 isolation sweep passes unchanged; p95 latency of the employees list is recorded before/after in `decisions-made.md`
9. `npm run test`, `test:integration`, `lint`, `build` pass; `prisma migrate status` clean

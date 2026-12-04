# Database Schema & Seed

## Overview

Write the complete Increment-1 Prisma schema in one pass, connect it to Neon, run the first migration, and seed enough data to develop against. Designing all tables together now prevents a Phase-3 requirement from needing a column Phase 1 forgot.

**Depends on:** 01

## Requirements

### Prisma setup

- Prisma installed at the repo root, `prisma/schema.prisma`
- `DATABASE_URL` points at a Neon Postgres branch
- Generated client is importable from `apps/api`

### Schema

Implement every model and enum from `project-overview.md` §4.2, exactly as specified:

**Platform scope:** `Tenant` · `Module` · `TenantModule` · `Device` · `UnknownSnHandshake` · `Invoice`

**Tenant scope:** `User` · `RefreshToken` · `Employee` · `Department` · `Designation` · `DeviceUserMap` · `PunchLog` · `AttendanceDay` · `Shift` · `LeaveRequest` · `LeaveBalance` · `AuditLog`

Every tenant-scoped model carries `tenantId`. Compound uniques and indexes as written in §4.2 — they are not optional, they are what makes tenant-scoped queries fast and prevents duplicate rows per tenant.

### Migration

- One initial migration, committed
- `npm run db:migrate` and `npm run db:studio` scripts

### Seed script

Idempotent — safe to run repeatedly.

- The 4 modules: `core_hr`, `attendance`, `ess`, `reports`
- One `super_admin` user (credentials from env, never hardcoded)
- One demo tenant "Acme Textiles" with all 4 modules active, seat limit 300
- Four users in that tenant, one per role, each linked to an employee
- ~15 employees across 3 departments and 5 designations, with a reporting manager set
- One default `Shift` named "General" — 09:00–18:00, 15 min grace, 240 min half-day threshold

## Notes

### Deferred models are still created

`Shift`, `LeaveRequest` and `LeaveBalance` belong to later increments, but their tables are created now so relationships are designed once. Leave them unused.

### PunchLog is append-only

No update or delete path may be written for `PunchLog`, now or later. See guardrail 9.

### Seed data is fictional

"Acme Textiles" and its people match the prototype's sample data so screens look familiar during development.

## Testing

1. `npm run db:migrate` applies cleanly against an empty Neon branch
2. `npm run db:studio` — all 18 tables present with expected columns
3. Run the seed — data appears
4. Run the seed **again** — no duplicate rows, no unique-constraint errors
5. Verify compound uniques: try inserting two employees with the same `code` in the same tenant → rejected; same `code` in a *different* tenant → allowed
6. `npm run build` passes

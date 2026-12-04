# Organization Structure — Legal Entities, Branches, Cost Centres

## Overview

Decision PRD-5: several legal entities from day one. Every later module (payroll registration numbers, branch policies, holiday calendars, geofences, scoped roles) hangs off this structure, so it is built before anything depends on it. Departments and designations already exist (spec 11); this adds the three missing levels and attaches employees to them.

**Implements:** PLT-001 (completes it), HRO-001 (structure editor, without effective-dating — see Notes), standing definition "fiscal year start per legal entity" (§15).
**Depends on:** 23

## Requirements

### Schema (migration `org_structure`)

- `LegalEntity { id, tenantId, name, legalName?, fiscalYearStartMonth (1–12, default 4), status active|inactive, createdAt }` — unique `(tenantId, name)`.
- `Branch { id, tenantId, legalEntityId, name, code?, address?, status }` — unique `(tenantId, legalEntityId, name)`. (Geofence, holiday calendar and policies attach later.)
- `CostCentre { id, tenantId, code, name, status }` — unique `(tenantId, code)`.
- `Employee`: `legalEntityId` (**required**), `branchId?`, `costCentreId?`, all `ON DELETE RESTRICT`.
- All three new tables: `tenantId` + RLS policy (spec 23) + registered with the scoping extension.
- **Backfill in the same migration:** every existing tenant gets one legal entity named after the tenant; every employee is attached to it. Tenant creation (spec 09's transaction) also creates the default legal entity.

### API (`/api/core-hr/…`, `org:manage`, module `core_hr`)

- `legal-entities`, `branches`, `cost-centres`: list / create / rename-edit / deactivate. **Deactivate, never delete** (PRD: nothing is hard-deleted); deactivating an entity with active employees is a 409 naming the count.
- Names trimmed, max 100, unique case-insensitively (same rule as spec 11 #3).
- Every change writes `legal_entity.*`, `branch.*`, `cost_centre.*` audit rows in the same transaction; no-op writes nothing.
- Employee create/edit (spec 12) accepts `legalEntityId`, `branchId`, `costCentreId`; a branch must belong to the chosen legal entity (400 otherwise). Employee list/detail return and filter by them.

### UI

- `/core-hr/org` gains three cards (legal entities, branches grouped by entity, cost centres) built the same way as the department card: dialog for ≤4 fields, per-card loading/empty/error/locked/forbidden states.
- Employee form: legal entity (required, preselected when the tenant has one), branch (filtered by entity), cost centre. Employees table: legal entity and branch filters; the Job tab shows all three.
- Settings → Company shows the entity count only; fiscal-year start is edited on the entity.

## Notes

- **Effective-dating:** the PRD wants "one legal entity, department, designation and branch *at any date*" and effective-dated org changes (HRO-001). This spec stores the *current* assignment. Spec 35 adds `EmploymentEvent` history and makes changes effective-dated; this spec's columns then become the "current" projection. Do not build history here.
- Tenant timezone stays on `Tenant` for now. A per-branch timezone is a Phase 2 question (PRD §17 "time-zone differences between branches").
- Statutory registration numbers (PF/ESI/PT) belong on the legal entity but are encrypted identifiers; they arrive with payroll (Phase 3), not here.

## Testing

1. Migration on a database with existing tenants: each gets one entity, every employee points to it, nothing else changes
2. Create entity → branch under it → cost centre; duplicate names (case-insensitive) rejected per level
3. Employee with a branch from a *different* entity → 400 on `branchId`
4. Deactivate an entity with active employees → 409 with the count; with none → 200
5. Tenant B cannot read, edit or attach tenant A's entity/branch/cost centre (404), body `tenantId` ignored
6. hr/tenant_admin manage; manager/employee 403 (`org:manage`)
7. Each mutation writes exactly one audit row; rollback leaves neither
8. Employees list filters by entity and branch; detail shows them; 390px layout OK
9. Spec-22 sweep and spec-23 RLS tests include the three new tables
10. `npm run test`, `lint`, `build` pass

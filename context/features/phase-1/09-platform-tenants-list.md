# Platform Console — Tenants List

## Overview

The Super Admin's list of client companies, and the flow to onboard a new one. This is how a customer gets into the system — there is no self-serve sign-up.

**Depends on:** 08

## Requirements

### Tenants list (`/admin/tenants`)

Reference: `ui-prototype/admin-tenants.html`

- Table: tenant name, status, employee count, active module count, subscription status, created date
- Search by name; filter by status
- Row click → tenant detail (spec 10)
- Counts only — **never** any employee names or HR records
- All five states from spec 03

### New tenant dialog

Creates the tenant and its first admin in one transaction:

- Company name, slug (auto-derived, editable, unique), timezone (default `Asia/Kolkata`)
- First Tenant Admin: name, email
- Module checkboxes with seat limit and validity dates
- On submit: create `Tenant`, its `TenantModule` rows, and one `User` with role `tenant_admin` and status `invited`
- Writes `audit_logs` (platform scope, `tenantId: null`)

### Guard

`withPlatformAdmin` only. No tenant context is ever resolved on these routes.

## Notes

### Super Admin sees counts, never content

This is a hard product rule, stated in the prototype and in guardrail form: the platform console shows counts, modules, devices and invoices only. Do not add an "impersonate tenant" or "view employees" affordance — not now, not as a debug feature.

### The invited admin cannot sign in yet

There is no invite email in Increment 1. For now, set the password through the seed/admin script. Invite emails come with the notifications work later.

### Slug

Used for display and future subdomain routing. Unique across the platform, lowercase, no spaces.

## Testing

1. Sign in as `super_admin` → `/admin/tenants` lists seeded tenants with correct counts
2. Sign in as `tenant_admin` → `/admin/tenants` returns 403
3. Create a new tenant with 2 of 4 modules enabled → appears in the list
4. Check the database: `Tenant`, two `TenantModule` rows, and one `tenant_admin` user with status `invited`
5. Duplicate slug → rejected with a clear field error
6. An `audit_logs` row exists with `tenantId: null` and the create action
7. Confirm the response payload contains **no** employee names — inspect the network tab
8. Search and status filter work
9. Empty, loading and error states render correctly
10. `npm run build` passes

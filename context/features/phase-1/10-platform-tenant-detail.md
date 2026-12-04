# Platform Console — Tenant Detail & Module Toggles

## Overview

The screen where a tenant's subscription actually lives: turning modules on and off, setting seat limits, prices and validity windows. A toggle here immediately changes what that tenant's users can see and call.

**Depends on:** 09, 06

## Requirements

### Tenant detail (`/admin/tenants/[id]`)

Reference: `ui-prototype/admin-tenant-detail.html`

- Header: name, status badge, slug, timezone, created date
- Summary counts: employees, users, devices, active modules
- Module subscription table, one row per module

### Module row fields

Matching `TenantModule` exactly: `plan` · `price` · `billingBasis` · `seatLimit` · `startsAt` · `endsAt` · `graceDays` · `status`

- Toggle to activate/deactivate
- Edit dialog for the subscription fields, including `graceDays` (whole number ≥ 0, default `0`)
- Status derives from dates (see "Status derivation" below): active · expiring · grace · expired · suspended
- While in grace, the row shows a "Grace" badge plus the days left (e.g. `Grace · 3 days left`)
- Seat usage shown as `used / limit` (e.g. `248 / 300`), with a warning style when over 90%

### Status derivation (single source of truth)

The stored `status` column is **not** trusted on its own: nothing in Increment 1 updates it when `endsAt` passes (no cron, by design). One pure helper, `deriveModuleStatus({ status, endsAt, graceDays }, now)`, in `packages/shared`, computes the effective status. Evaluated in this order:

1. Stored `status` is `suspended` → **suspended** (a manual decision; dates never override it)
2. `now` is after `endsAt + graceDays` → **expired**
3. `now` is after `endsAt` but still inside the grace window → **grace** (still usable, shown with its own badge)
4. `endsAt` is within the next 14 days → **expiring**
5. Otherwise → **active**

`graceDays` defaults to `0`, so with no grace configured access stops **immediately** once `endsAt` passes. Grace is opt-in per tenant module, set by the super admin in the edit dialog.

`expired` and `suspended` lock the module (`MODULE_LOCKED`); `active`, `expiring` and `grace` keep it usable.

**`grace` is derived-only.** It is never written to the database, so the Prisma `SubStatus` enum stays `active · expiring · expired · suspended` and needs no migration. The helper returns a wider type, `EffectiveModuleStatus = SubStatus | "grace"`, exported from `packages/shared`; the stored column keeps the narrow type. Anything that displays status (`apps/web/src/lib/status.ts`, the tenants list filter/labels in `tenants-page.tsx`) must handle `grace`, with a warning-toned badge distinct from `expiring`.

On the tenants list, a tenant's overall status picks the worst module in this order: `suspended` → `expired` → `grace` → `expiring` → `active` (extend `SUBSCRIPTION_SEVERITY` in `tenants/service.ts`). `activeModuleCount` still counts only modules whose effective status is `active`.

This helper is the only place the rules live. It must be used by:

- `withTenant` (API gating) — replaces the raw `status` check
- `getSession` (`enabledModules` → sidebar) — so UI and API never disagree
- `listTenants` (`subscriptionStatus` / `activeModuleCount`) — the list must match the detail page
- this page's status badges

### Schema change

Add `graceDays Int @default(0)` to `TenantModule`. This needs a new migration (`prisma migrate dev`, never `db push`) and the same line in `project-overview.md` §schema. Include `graceDays` in the shared Zod schemas and in the `tenant_module.update` audit diff. Existing rows get `0`, so current behaviour (apart from the fix) is unchanged.

### Immediate effect (BO-1)

Toggling a module takes effect immediately for both UI and API — no cache, no delay, no re-login. The tenant's next request reflects it.

### Auditing

Every toggle and every field edit writes `audit_logs` via `writeAudit()` in the same transaction, action `tenant_module.toggle` or `tenant_module.update`, with a `from`/`to` diff.

### Guard

`withPlatformAdmin` only.

## Notes

### Keep pricing out of the gating path

`billingBasis` and `price` are **stored**, not computed against. Module gating asks only *"is this module active for this tenant"* — never *"what does it cost"*. Pricing arithmetic belongs in billing (Phase 2), nowhere near the request path.

### Deactivating is not deleting

Turning a module off hides it and blocks its routes. It does **not** delete that module's data — a tenant who resubscribes gets their records back.

### Expiry must be enforced, not just displayed

Showing "expired" on this page while the tenant's API calls still succeed would be a revenue bug. Gating has to go through `deriveModuleStatus`. The existing `with-tenant.test.ts` cases set `status` to `expired` by hand, which does not catch this — add cases where stored `status` is `active` but `endsAt` is in the past.

### Seat limit is not enforced yet

Display usage against the limit, but do not block employee creation on it in Increment 1. Enforcement is a billing decision that comes with Razorpay.

## Testing

1. Open a tenant's detail → all four module rows with correct fields
2. Toggle `attendance` **off** → save → audit row written with the correct diff
3. In another browser, signed in as that tenant's `hr`: reload → Attendance group gone from the sidebar, and a direct call to an attendance route returns `MODULE_LOCKED`
4. Toggle back **on** → tenant regains access on next load, no re-login
5. Confirm the attendance data still exists after the off/on cycle
6. Set `endsAt` within 14 days → status shows "expiring"
7. Set `endsAt` in the past with `graceDays = 0` (stored `status` still `active`) → status "expired", tenant's API calls for that module return `MODULE_LOCKED` immediately and the sidebar group disappears
8. Set `endsAt` 2 days in the past with `graceDays = 5` → status "grace" (own badge, `3 days left`), module still works and the sidebar group stays; set `graceDays = 1` → status "expired", module blocked
9. A `suspended` module stays blocked even when `endsAt` is in the future
10. Tenants list (spec 09) shows the same derived status as the detail page for the same tenant
11. Edit seat limit below current usage → saves, shows the over-limit warning, does **not** block anything
12. As `tenant_admin`, hit this route → 403
13. Every change produced exactly one audit row (grace edits included, with `graceDays` in the diff), and a forced failure produces none
14. Unit tests for `deriveModuleStatus` cover: suspended-wins, exactly at `endsAt`, inside grace, exactly at end of grace, 14-day boundary, `graceDays = 0`
15. `npm run build` passes

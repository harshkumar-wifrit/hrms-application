# Tenant Middleware, Module Gating & RBAC

## Overview

The security core of the product. Three middleware functions plus a central query-scoping layer that together guarantee a tenant can never read another tenant's data. Every feature after this one depends on it.

**Depends on:** 04

## Requirements

### `src/lib/rbac.ts`

The permission matrix from `project-overview.md` §2.2, as code. This file becomes the source of truth — the document then describes it.

- Permission keys: `employee:read`, `employee:write`, `employee:import`, `attendance:read`, `attendance:correct`, `attendance:check-in`, `leave:apply`, `leave:approve`, `leave:policy`, `device:map-users`, `report:view`, `report:export`, `settings:manage`
- Each role maps a permission to a scope: `all` · `team` · `self` · `none`
- A single `can(role, permission)` helper returning the scope

### `withTenant(handler, { module, permission })`

Runs four gates in order, per the flow diagram in §8:

1. **Session** — valid access token, else 401
2. **Tenant** — resolve `tenantId` **from the token only**. Never from a URL, body, query or header.
3. **Module** — is the module active in `tenant_modules`? If not → 403 with a distinguishable `MODULE_LOCKED` code so the UI can render the right state
4. **Permission** — does `can(role, permission)` allow it? If not → 403

Attaches `{ userId, tenantId, role, scope }` to the request for the handler.

### `withPlatformAdmin(handler)`

Separate path for `/admin/*`. Requires `role === super_admin`. **Not** tenant-scoped — it must never resolve or apply a `tenantId`.

### Central tenant scoping

A Prisma client extension (or equivalent repository layer) that automatically adds `tenantId` to every query on a tenant-scoped model, taken from request context.

This exists so tenant isolation does not depend on developers remembering. A query that somehow runs without tenant context on a tenant-scoped model must **throw**, not silently return everything.

### Scope enforcement

- `all` → every employee in the tenant
- `team` → the requesting user's direct and indirect reports, resolved through `Employee.managerId`
- `self` → only the requester's own linked employee record

### The 404 rule

A record belonging to another tenant returns **404, not 403**. We do not confirm that an id exists elsewhere. (Guardrail 4.)

## Notes

### This is the highest-risk code in the product

A missed `tenantId` filter is a cross-tenant data leak — the worst bug this product can have. Prefer a mechanism that is impossible to forget over a convention that must be remembered.

### Super Admin sees no HR data

`withPlatformAdmin` grants access to tenants, modules, devices and invoices — never employees, attendance or leave. There is no "god mode" path into tenant data.

### Unit tests are required here

This is the one spec where unit tests are not optional. Cover: missing tenant context throws, cross-tenant read returns 404, disabled module returns `MODULE_LOCKED`, each role × permission combination resolves the expected scope.

## Testing

1. Seed a **second** tenant with its own employees
2. Log in as Tenant A's HR → list employees → only Tenant A's appear
3. Request a Tenant B employee by id as Tenant A → **404** (not 403, not 200)
4. Forge a request with a different `tenantId` in the body/query/header → ignored, session tenant wins
5. Disable `core_hr` for Tenant A → its employee routes return `MODULE_LOCKED`
6. Log in as `manager` → employee list contains only their reports; a non-report by id → 404
7. Log in as `employee` → `self` scope only
8. Hit `/admin/tenants` as `hr` → 403
9. Hit a tenant route as `super_admin` → denied with the Super Admin message
10. Write a query against a tenant-scoped model without context → throws
11. `npm run test` passes, `npm run build` passes

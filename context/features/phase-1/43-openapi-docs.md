# OpenAPI Description & API Docs (Swagger UI)

## Overview

The PRD's technology choice for the API is "REST with an OpenAPI description" (§14, "API style"), and its test strategy lists contract tests "against the published description" (§17). Today the API has no machine-readable description at all: the only record of an endpoint is its router file. This spec publishes one OpenAPI 3.1 document for every mounted route, serves it with Swagger UI for developers, and adds a test that fails when a route exists without an entry — so the description cannot silently go stale.

The description is built from the Zod schemas already shared with the web app (`@hrms/shared`), so request shapes have a single source. It documents behaviour; it does not enforce any (guards, RBAC, tenancy and RLS are untouched).

**Implements:** PRD §14 "API style" (OpenAPI description), §17 "Contract" row (the published description exists and is checked), §12 "Public API principles" (internal API from Phase 1). No requirement ID changes status, so `prd-traceability.md` needs no row edit.
**Depends on:** 22 (the route-enumeration helper and the "every route has a case" manifest pattern), 25 (permissions are data, so a route's `permission` string is its stable documented contract)

## Requirements

### Generation

- **Zod 4's built-in `z.toJSONSchema()`** converts the shared request schemas — no `zod-to-openapi` package. New runtime dependency: `swagger-ui-express` in `apps/api` only. New dev dependency: an OpenAPI validator (`@apidevtools/swagger-parser`) for the test below. Nothing is added to `apps/web` or `packages/shared`.
- `apps/api/src/openapi/` holds the registry and the document builder:
  - `registry.ts` — `describeRoute({ method, path, summary, tags, guard, request?: { params?, query?, body? }, responses })`; each `request` slot takes a Zod schema from `@hrms/shared`. The route handlers themselves are **not** rewritten; descriptions sit beside them in `modules/<name>/openapi.ts`, one file per module, imported once from `openapi/index.ts`.
  - `build.ts` — `buildOpenApiDocument()` returns the OpenAPI 3.1 object: `info` (title, `version` from `apps/api/package.json`), one server (`/`), tags per module, security scheme, shared components.
- **Shared components:** the error body `{ error: { code, message, field? } }` (the shape `error-handler.ts` returns) is declared once as `ApiError` and referenced by every `4xx/5xx` response; `401`, `403`, `404`, `409`, `422/400 VALIDATION_ERROR` and `MODULE_LOCKED` responses reuse it. A cross-tenant id is documented as `404`, never `403`.
- **Security scheme:** cookie auth (`access_token` httpOnly cookie, `in: cookie`). No bearer/API-key scheme is invented — the PRD's API tokens and service accounts are Phase 6.
- **Per-operation guard note:** every operation's description states its guard — `Platform admin only`, or `Tenant route · module <code> · permission <key>` (or `any signed-in tenant user`). Roles are never listed: access is the union of a tenant's role grants, resolved per request (spec 25), so the permission key is the only stable contract.
- **Responses:** request bodies, queries and params use the shared schemas. Responses use small response schemas defined in the `openapi.ts` files, limited to the fields the web app actually reads; where a service returns a large shape, the schema says so with `additionalProperties: true` rather than guessing. Response-body drift is **not** detected by this spec (see Notes).

### Keeping it honest (the part that matters)

- `withTenant()` and `withPlatformAdmin()` tag the handler they return with their guard (`{ kind: 'tenant', module?, permission? }` / `{ kind: 'platform' }`) on a symbol property. No behaviour change.
- A unit test enumerates the real routes with `enumerateRoutes(API_MOUNTS)` (spec 22) and asserts, in both directions:
  1. every mounted route has a registry entry (the failure message names the missing `METHOD /path`), and every entry maps to a mounted route (no stale docs);
  2. each entry's declared `guard` equals the tag on the route's handler, so a documented permission cannot differ from the enforced one;
  3. every route outside `/health*` is documented — `/health` and `/health/worker` are listed under a `system` tag by hand because they are not on a router.
- A second test builds the document and validates it as OpenAPI 3.1 with the validator; it also fails on duplicate `operationId`s (`operationId` = `<module>.<action>`, e.g. `employees.list`).
- The path parameter syntax is converted (`:id` → `{id}`) in `build.ts` only; registry entries use the Express form so test 1 can compare them literally.

### Serving

- `GET /api/openapi.json` — the document. `GET /api/docs` — Swagger UI. Both mount in `app.ts` **before** the `API_MOUNTS` loop and are not in `API_MOUNTS`, so the route sweep (cross-tenant, permission matrix) does not treat them as product routes.
- **Environment control** (new in `lib/env.ts`, Zod-validated): `API_DOCS` = `off | admin | open`, default `open` when `NODE_ENV` is `development`/`test`, `off` in production.
  - `off` — both routes return 404 (not 403: do not reveal the feature exists).
  - `admin` — the docs sit behind `withPlatformAdmin` (a signed-in `platform_admin`; tenant users get 403, anonymous 401). This is the only production value we expect to use.
  - `open` — no auth; development only. Startup **refuses** `API_DOCS=open` when `NODE_ENV=production`.
- **Helmet:** Swagger UI needs inline scripts/styles. The default CSP stays untouched for every other route; the docs routes get a scoped CSP (`script-src 'self' 'unsafe-inline'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data:`) set on the docs router only.
- **Try it out:** the UI runs on the API's own origin, so `POST /api/auth/login` from the UI sets the cookie for that origin and later calls carry it. No CORS change. The sample `tenantId` is never offered as a parameter anywhere — it does not exist in any request (it comes from the session only).

### Coverage of this first pass

Document every route currently mounted in `API_MOUNTS`: `auth`, `tenants`, `devices`, `jobs`, `core-hr` (employees, departments, designations, legal entities, branches, cost centres) and `settings`. The `/iclock/*` receiver does not exist yet (spec 16 is paused) and is out of scope; when it ships it is device-authenticated, not cookie-authenticated, and must add its own security scheme.

### Workflow change (document it)

- Add to `context/coding-standards.md` (API section): *a new or changed route updates its `modules/<name>/openapi.ts` in the same commit; the route-coverage test fails otherwise.* One line each in `CLAUDE.md` (Architecture rule list) and `project-overview.md` §8 if it describes the API layer.
- Add a PRD-conflict entry to `context/decisions-made.md`: PRD §12 principle 1 requires "Versioned REST under a path version"; the API is mounted at unversioned `/api/*`. This spec documents the current paths and does **not** introduce `/v1`. Marked **confirm with Aditya** — adding a version prefix is a breaking change for `api-client.ts` and every Server Component fetch, so it needs its own spec.

## Notes

- **Not a typed client.** Generating `api-client.ts` types from the document is a natural follow-up but is explicitly out of scope; the hand-written client stays.
- **Response drift is the known gap.** The tests guarantee that every route is described and that documented guards match enforced guards. They do not compare response bodies to the schemas. If that matters (it does before any partner API in Phase 6), a follow-up adds contract tests that call each route in the integration suite and validate the live response against the document.
- **No new business logic, no schema/migration, no audit rows** — nothing reads or writes the database.
- Do not describe `platformPrisma`-only internals, job payloads or the worker; `/api/jobs` is documented as a platform route like any other.
- The registry is hand-maintained by design. Automatic extraction from Express would need every handler to declare its schemas, which means rewriting every route; the coverage test gives the same safety with less churn.

## Testing

1. `GET /api/openapi.json` (`API_DOCS=open`) returns a document that passes the OpenAPI 3.1 validator; no duplicate `operationId`s
2. `GET /api/docs` renders Swagger UI in the browser with all tags; "Try it out" on `POST /api/auth/login` then `GET /api/auth/me` works with the cookie set by the UI
3. Add a throwaway route without a registry entry → the coverage test fails naming `METHOD /path`; add an entry for a route that does not exist → it fails as stale
4. Change a documented `permission` to a different key → the guard-equality test fails; restore it
5. `withTenant` / `withPlatformAdmin` behaviour is unchanged: existing `with-tenant.test.ts`, `with-platform-admin.test.ts` and the permission/isolation integration suites pass untouched
6. `API_DOCS=off` → `/api/docs` and `/api/openapi.json` are 404; `API_DOCS=admin` → anonymous 401, `tenant_admin` 403, `platform_admin` 200
7. Starting with `NODE_ENV=production` and `API_DOCS=open` exits with a clear error
8. Every other route still sends the default Helmet CSP; only the docs routes carry the relaxed one
9. No request in the document has a `tenantId` parameter or body field; cross-tenant ids are documented as 404
10. Spot-check in Swagger UI: the employees list shows its query params (paging, sort, filters) and the `ApiError` shape on its 4xx responses, matching what the web app sends
11. `npm run test`, `npm run test:integration`, `npm run lint` and `npm run build` pass for all workspaces

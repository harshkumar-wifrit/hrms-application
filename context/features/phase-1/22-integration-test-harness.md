# Integration Test Harness — Real-Postgres Tests

## Overview

Until now tenant isolation, audit atomicity and permission checks were proven by throwaway scripts that were deleted afterwards (see the five "no committed integration test" items in `todos.md`). The PRD makes these release gates: "automated tests that attempt cross-tenant reads on every release" (§13), "tests generated from the matrix" and "sign in as tenant A and attempt every read and write against tenant B identifiers" (§17). This spec builds the harness and commits the checks that already exist as scripts, so every later spec adds tests instead of scripts.

**Implements:** AC-01 (harness for it), PRD §13 "Multi-tenant isolation", §17 high-risk areas 3 and 4.
**Depends on:** 21 (merged)

> This spec is written to be implemented in a fresh session with no other context. Read `CLAUDE.md`, `context/coding-standards.md` and this file; everything else you need is below.

## Facts about the repo you must know (verified)

- Monorepo (npm workspaces). API is `apps/api` (Express 5.2.1, TypeScript strict, ESM, Vitest 5.0.2, Prisma 7.10.0 with `@prisma/adapter-pg`). Tests today are `*.test.ts` next to the source, all mocked, run with `vitest run`.
- `apps/api/src/index.ts` builds the Express app **and calls `app.listen()` at import time**, so tests cannot import the app. Routers: `authRouter` (`/api/auth`), `tenantsRouter` (`/api/tenants`), `devicesRouter` (`/api/devices`), `coreHrRouter` (`/api/core-hr`), `settingsRouter` (`/api/settings`), each in `src/modules/<name>/routes.ts`. Plus `GET /health`.
- `src/lib/prisma.ts` creates the client from `process.env.DATABASE_URL` **at import time**; `src/lib/env.ts` Zod-parses `process.env` at import time; `src/lib/load-env.ts` calls `dotenv.config()` for the repo-root `.env` — **dotenv never overrides a variable that is already set**. So the test process must set `process.env.DATABASE_URL` to the test database *before any app module is imported*.
- Express 5: `router.stack[i].route.path` and `.methods` exist, but the **mount path is not stored** on the router — you must keep your own table of `[basePath, router]`.
- Tenant scoping: `src/lib/tenant-scope.ts` (`TENANT_SCOPED_MODELS`, `tenantPrisma`, `runWithTenantContext`). Guards: `src/middleware/with-tenant.ts`, `with-platform-admin.ts`. Permissions: `src/lib/rbac.ts` (`can`, the `matrix`, `Permission`). Audit: `src/lib/audit.ts` (`writeAudit`, `listTenantAuditLogs`). Tokens: `src/lib/tokens.ts` (`signAccessToken`), cookie names in `src/lib/cookies.ts` (`access_token`, `refresh_token`).
- Login is rate limited **in memory per process**: 5 per email and 20 per IP per 15 minutes (`src/middleware/rate-limit.ts`). Tests must not hit `/api/auth/login` more than ~15 times per worker; mint tokens directly instead (below).
- Database: Neon Postgres. The dev database is `DATABASE_URL`. **A dedicated test branch already exists** (see Prerequisites). The Neon branch's *database name is `neondb`* (only the branch is called `test`), so a "database name contains test" rule cannot be used.
- Roles in `Role` enum: `platform_admin`, `tenant_admin`, `hr`, `manager`, `employee`. Modules: `core_hr`, `attendance`, `ess`, `reports` (rows in the `Module` table, seeded by `prisma/seed.ts`).
- `prisma/schema.prisma` models that carry `tenantId` but are **not** in `TENANT_SCOPED_MODELS` on purpose: `TenantModule`, `Device`, `Invoice` (platform-written). `UnknownSnHandshake` has no tenantId.

## Prerequisites (owner has done these — verify, do not redo)

- Neon branch `test` created, **schema only**, 0 tables, separate endpoint from dev. Its pooled connection string is in the root `.env` as `DATABASE_URL_TEST` (never print it; mask passwords in any output).
- **Still to add to `.env`** (non-secret) by the implementer or owner: `TEST_DB_ALLOWED_HOST=ep-super-sound-b3jjdq69-pooler.c-4.ap-southeast-1.aws.neon.tech` (the host of `DATABASE_URL_TEST`). Add both keys, empty/placeholder, to `.env.example`.

## Requirements

### 0. Small refactor: split the app from the listener

- New `apps/api/src/app.ts` exporting `createApp()` (everything currently in `index.ts` up to and including `errorHandler`) and `export const API_MOUNTS: ReadonlyArray<readonly [string, Router]>` — the single list `createApp` itself iterates to `app.use(base, router)`, so the table cannot drift from the app.
- `index.ts` keeps `import "./lib/load-env.js"`, imports `createApp`, calls `listen`. No behaviour change; run the existing tests to confirm.

### 1. Safety: the runner can never touch dev or production

The integration runner **refuses to start** (exit non-zero, message naming the rule, no connection made) unless **all** hold:
1. `DATABASE_URL_TEST` is set and parses as a URL;
2. its **host differs** from the host of `DATABASE_URL` and of any other `DATABASE_URL*` variable in the environment;
3. its host **equals `TEST_DB_ALLOWED_HOST`** (an explicit, typed opt-in);
4. `NODE_ENV !== "production"`.
This lives in one function `assertSafeTestDatabase(env)` in `apps/api/src/test-support/safety.ts`, unit-tested (plain `*.test.ts`, no DB) for each failing case. Passwords are never printed.

### 2. Harness

- Files: `apps/api/vitest.integration.config.ts`; `src/**/*.int.test.ts` for tests; helpers in `apps/api/src/test-support/` (type-checked by `lint`, excluded from the build). Add `src/test-support/**` to the excludes in `tsconfig.build.json` (it already excludes `*.test.ts`). Exclude `**/*.int.test.ts` from the existing `vitest.config.ts` so `npm run test` stays DB-free and fast.
- Scripts: `apps/api` → `"test:integration": "vitest run --config vitest.integration.config.ts"`; root `package.json` → `"test:integration": "npm run test:integration --workspace=apps/api"`.
- **Env override order (critical):** a `setupFiles` entry runs first in every worker: load the repo-root `.env` via `src/lib/load-env.js`, call `assertSafeTestDatabase`, then **overwrite** `process.env.DATABASE_URL = process.env.DATABASE_URL_TEST`. Only after that may anything import `prisma.ts`/`env.ts`/the app. Keep the original dev URL only inside the safety check, never exported.
- **Global setup** (once per run, main process, as the DB owner): safety check → `prisma migrate deploy` against the test URL (spawn with `env: { ...process.env, DATABASE_URL: testUrl }`; `prisma7.config.ts` reads `DATABASE_URL`) → upsert the four `Module` rows → `TRUNCATE` every app table except `_prisma_migrations` and `Module` (`CASCADE`) for a clean slate. Cleanup/truncate uses raw SQL as the owner, so it is not blocked by the append-only rule for `PunchLog` (specs 23/28 will revoke this from the *app* role only).
- Limit workers (e.g. `maxWorkers: 2`) to stay inside Neon's pooled-connection limits; each file creates its own tenants (random slug) so files are independent.
- Server under test: `createApp()` listening on an ephemeral port (`http.createServer(app).listen(0)`), called with native `fetch`; **no new dependencies** (no supertest). A small `client(baseUrl, user)` wrapper sets `Cookie: access_token=…` and parses JSON.

### 3. Helpers (`src/test-support/`)

- `createTenant({ name?, modules?: ModuleCode[] })` — tenant + `TenantModule` rows (active, `endsAt` in the future), returns ids.
- `createUser(tenant, role, { withEmployee? })` — every non-platform user is backed by an `Employee` (decision D14); unique email; returns `{ user, employee }`. `createPlatformAdmin()`.
- `createEmployeeTree(tenant)` — a small manager→report chain for team-scope tests.
- `tokenFor(user)` — mints a **real** access token with `signAccessToken` (same secret and verification as production) and returns the cookie header. Use this everywhere except the few tests that exercise `/api/auth/*` itself.
- `seedAllModels(tenant)` — one row in every tenant-scoped model, so a leak of any model is detectable.
- `deleteTenants(ids)` — best-effort removal in foreign-key order after a file (the global truncate is the backstop).
- Tests are named by requirement ID: `describe("AC-01 …")`, `it("PLT-006 …")`.

### 4. Committed tests (convert the old scripts)

1. **Isolation sweep, generated.** Walk `API_MOUNTS`; for every `route` build the key `"METHOD /base/path"`. A manifest `route-cases.ts` maps each key to either `{ kind: "tenant", resource, ... }`, `{ kind: "platform" }` or `{ kind: "public" }`. For every `tenant` route, signed in as tenant A, request it with **tenant B's ids** (path params, body references such as `managerId`/`departmentId`), and also with a `tenantId` smuggled in body, query and header: expect **404 (never 403, never B's data)** for id routes, B's rows absent from lists, and B's rows unchanged in the database afterwards. For `platform` routes assert tenant users get **403**. **A route missing from the manifest fails the suite** ("route X has no isolation case").
2. **Model coverage guard.** Using `Prisma.dmmf`, every model with a `tenantId` field must be in `TENANT_SCOPED_MODELS` or in an explicit `PLATFORM_MODELS_WITH_TENANT_ID` allow-list in the test (`TenantModule`, `Device`, `Invoice`); otherwise fail naming the model. (Future specs add models, so this keeps spec 23's RLS list honest.)
3. **No-context throws.** The scoped client throws when used outside `runWithTenantContext` (real client, not a mock).
4. **Permission matrix, generated from `rbac.ts`.** For every role × `Permission`, hit one representative route per permission (table in the manifest) and assert allowed/denied/scoped exactly as `can()` says, including `team` scope (manager sees direct + indirect reports only, a non-report id → 404) and the `employee` refusal on the employees directory.
5. **Module gating.** Suspend each module through `PATCH /api/tenants/:id/modules/:code/toggle` as platform admin: its routes return `MODULE_LOCKED`; `/api/settings/*` stays reachable with every module suspended.
6. **Audit atomicity.** For a department create and a tenant-module toggle: inject a failure after the mutation and after the audit insert (a throwaway Postgres trigger that raises, created and dropped in the test, or a fault-injecting wrapper) → neither the row nor the audit entry exists. `listTenantAuditLogs()` never returns tenant B's rows or `tenantId: null` rows, tested with a foreign `recordId` directly (closes `todos.md` item for the "direct cross-tenant read" gap).
7. **Session gates.** A disabled user's next request → 401; a role change applies on the next request with the old token; refresh-token rotation, reuse revokes the family (this one uses real `/api/auth/*`; keep login calls ≤ 15 per worker).
8. **Converted live checks** from specs 12, 14, 15: 12 racing A→B / B→A manager edits → exactly one 200 and one 409 per round; hr/manager/employee → 403 on every settings route; `tenantId` in a body ignored; reassigning a device never rewrites existing `PunchLog.tenantId`; registering a device clears the matching `UnknownSnHandshake`.

### 5. Housekeeping

- Close the five "no committed integration test" entries in `context/todos.md` (the `writeAudit()` live items, employees, settings, devices) with a pointer to this spec; keep any gap this suite does not cover.
- `context/coding-standards.md` → Testing: new routes must be added to `route-cases.ts` (the suite fails otherwise); new tenant-scoped models need an isolation case and must be in `TENANT_SCOPED_MODELS`.
- `.env.example`: add `DATABASE_URL_TEST=` and `TEST_DB_ALLOWED_HOST=` with a comment.
- Add a decisions entry to `context/decisions-made.md` ("Spec 22") for the choices made (fetch instead of supertest, host allow-list instead of a database-name rule, `app.ts` split).

## Notes

- Why a real HTTP app rather than calling services: the guards (`withTenant`, `withPlatformAdmin`) are the thing under test.
- There is no CI yet (spec 42 adds it); the command is local. A dedicated Neon branch means no cleanup risk; the Neon branch has **no auto-delete** (the owner set it to never expire).
- Expect the first runs to find real gaps. Fix a gap here only if it is a tenant-isolation bug; otherwise log it in `todos.md` with the failing case kept as `it.todo`.
- Do not mock Prisma, the guards or Express in `*.int.test.ts`.
- Specs 23–41 each extend this suite: new tenant tables → an isolation case, new routes → a manifest entry.

## Testing (acceptance for this spec)

1. `npm run test:integration` with `DATABASE_URL_TEST` unset → exits non-zero with the rule named, no connection attempted
2. With `DATABASE_URL_TEST` set to the dev URL, or `TEST_DB_ALLOWED_HOST` missing or different → refuses naming the rule (unit-tested for each case without a database)
3. Add a dummy route to a router without a manifest entry → the sweep fails naming it; add a model with `tenantId` to the schema without registering it → the guard fails naming it
4. Break tenant scoping on purpose (comment out the extension for one query) → the sweep fails
5. All converted checks pass; a second run immediately after the first passes too and leaves only `Module` rows and no leftover tenants
6. `npm run test` (no DB, still fast), `npm run lint`, `npm run build` pass; `prisma migrate status` against the **dev** database is untouched and clean
7. The dev database is verified unchanged (row counts before/after) — the suite must never write to it

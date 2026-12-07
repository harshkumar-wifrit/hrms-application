# Coding Standards

Rules for this codebase. When this file and `project-overview.md` disagree, project-overview wins on *what* we build; this file wins on *how* we write it.

---

## TypeScript

- Strict mode everywhere, in all three packages
- No `any` — use proper types or `unknown` and narrow
- Define types for all props, API responses and data models
- Type inference where obvious, explicit types where they aid the reader
- Shared types between `web` and `api` live in `packages/shared` — never duplicate a type across apps

## Monorepo

```
apps/web        Next.js — presentation only
apps/api        Express — all business logic
packages/shared Types, Zod schemas, enums used by both
```

- **Business logic never lives in `apps/web`.** If you are writing a rule about attendance, permissions or subscriptions in a React file, it belongs in the API.
- `packages/shared` has no runtime dependencies on either app
- `packages/shared/src` is split by domain (`enums.ts`, `employees.ts`, `roles.ts`, `notifications.ts` …); `index.ts` is a barrel of `export * from "./x.ts"` lines and nothing else. A new contract goes in its domain's file, or in a new file plus one barrel line — never at the end of `index.ts`. Helpers used by more than one domain live in `common.ts`; the barrel re-exports them by name, and only the ones that are public
- Shared files import each other as `./name.ts` — never `./name.js` or extensionless. The package has no build and is loaded as source by `tsc`, tsx/Vitest, Next and plain Node; `.js` passes everything except Node, so it works in dev and crashes the production API at boot. `allowImportingTsExtensions` (shared, web) and `rewriteRelativeImportExtensions` (api) exist for this, and `apps/api/src/shared-runtime.test.ts` fails if it regresses
- Import across packages by workspace name, never by relative path traversal (`../../../api`)

## React

- Functional components only
- One job per component — if it fetches, transforms and renders, split it
- Extract reusable logic into custom hooks
- Props typed with an interface; no inline prop types on non-trivial components

## Next.js

**We have a separate Express API. This changes the usual Next.js advice.**

- Server Components by default
- `'use client'` only when needed: interactivity, hooks, browser APIs
- **Do not use Server Actions.** All mutations call the Express API. The API is the single place business rules live; a Server Action that duplicates a rule is a bug waiting to happen.
- **Do not create Next.js API routes** for product endpoints. The only acceptable route handlers are Next-specific concerns (e.g. health check, OG image).
- Server Components fetch from the API server-side, forwarding the session cookie from `next/headers`
- Client Components call the API through the typed client in `src/lib/api-client.ts` — never bare `fetch` scattered through components
- Dynamic routes for detail pages: `employees/[id]`, `tenants/[id]`

### Route groups

```
src/app/(auth)/       login — no shell
src/app/(dashboard)/  tenant app — shell layout, module-gated nav
src/app/admin/        platform console — platform_admin only
```

## Tailwind CSS v4

**CRITICAL**: We use Tailwind CSS v4, which is CSS-first.

- **DO NOT** create `tailwind.config.ts` or `tailwind.config.js` — those are v3
- All theme configuration goes in `src/app/globals.css` under `@theme`
- Token names match `ui-prototype/assets/styles.css` so prototype references map predictably
- `--success`, `--warning`, `--info` (+ `-soft` variants) are our additions to the stock shadcn token set

```css
@import "tailwindcss";

@theme {
  --color-success: oklch(...);
}
```

## Styling

- Tailwind for all styling; shadcn/ui for components
- No inline styles
- **Light and dark both fully supported** — neither is an afterthought
- **Status colours come from the status helper, never chosen per screen:**
  present → `success` · late / half day → `warning` · absent → `destructive` · leave → `info`
- Dialog for short forms (≤4 fields) and confirmations; Sheet for long create/edit forms
- Destructive actions use AlertDialog, and require a reason where the record is audited
- **Never copy markup or CSS classes from `ui-prototype/`.** Read it for layout, copy and states; build with real shadcn components.

## Express API

```
src/middleware/   withTenant (session → tenant → module → permission) · withTenantSession · withPlatformAdmin — there is no separate requireModule
src/modules/      one folder per feature area
src/iclock/       device receiver — mounted separately
src/lib/          prisma clients, tenant-scope, access/, audit, notify/, approvals/, field-protection/
src/jobs/         queue, registry, runner, scheduler (worker entry: src/worker.ts)
src/openapi/      describeRoute registry and document builder
```

Each module folder holds:

- `routes.ts` — thin: validate input, call service, shape response
- `service.ts` — business logic, receives tenant context explicitly as an argument
- `schema.ts` — Zod schemas (re-exported from `packages/shared` when the web app needs them too)

Rules:

- Routes contain no business logic and no direct Prisma calls
- Services never read `req` — pass them what they need
- A new or changed route updates its `modules/<name>/openapi.ts` in the same commit (`describeRoute()`: path, guard, request schemas from `@hrms/shared`, responses). `src/openapi/openapi.test.ts` fails when a route has no entry, an entry has no route, or the documented guard differs from the one `withTenant`/`withPlatformAdmin` enforces. Docs are at `/api/docs` and `/api/openapi.json` (`API_DOCS`)
- Middleware order: `helmet` → `cors` → `json` → `cookieParser` → routes
- `/iclock/*` mounts on its own router with its own rate limiting, **before** any session middleware — devices have no session

## Multi-tenancy

**The most important section in this file.** A missed tenant filter is a cross-tenant data leak.

- **Never** accept `tenantId` from a URL, body, query or header. It comes from the verified token, always.
- All tenant-scoped queries go through the scoped Prisma client (`tenantPrisma`, and `tenantTransaction(fn)` for anything atomic). A query without tenant context must **throw**, not return everything.
- **Postgres enforces isolation too (row-level security, spec 23).** Tenant requests connect as `hrms_app`, which has no `BYPASSRLS`; every `tenantPrisma` statement runs in a transaction that first sets `app.tenant_id`, and each policy matches only that tenant's rows (no setting = no rows). The Prisma extension is the first wall, RLS the second — never rely on the extension alone, never remove either.
- **Two clients, chosen on purpose** (`lib/prisma.ts`): `tenantPrisma`/`tenantTransaction` (`lib/tenant-scope.ts`) for tenant code; `platformPrisma` (role `hrms_platform`, `BYPASSRLS`) only for login, `/admin/*`, `/iclock/*`, workers and the seed. ESLint (`apps/api/eslint.config.mjs`) rejects `platformPrisma` in any `modules/` directory other than `auth`, `tenants`, `devices` and `jobs`, and in `src/jobs/` outside `queue.ts`, `runner.ts`, `scheduler.ts` and `health.ts` (a job handler runs for one tenant), rejects the raw `appPrisma` anywhere but `tenant-scope.ts`, and rejects `tenantPrisma.$transaction()` (use `tenantTransaction`, which sets the tenant).
- A record belonging to another tenant returns **404, not 403**. We never confirm an id exists elsewhere.
- Platform routes use `withPlatformAdmin` and **never** resolve a `tenantId`
- Platform Admin has no path to tenant HR data — not in features, not in debug tooling

### Checklist for every new tenant-scoped model

Every item is enforced by a test that names the model when it is missing. Do them in the same commit as the model.

1. **Schema:** a `tenantId` field with a relation to `Tenant`, `@@index([tenantId])` (plus the compound indexes you filter by), and compound uniques scoped by tenant (`@@unique([tenantId, …])`).
2. **Migration — RLS in the same migration that creates the table** (`prisma migrate dev`, then edit the SQL before applying):
   - `GRANT` the table explicitly to `hrms_app` and `hrms_platform` — only the verbs it needs (there are no default privileges); append-only tables get `SELECT, INSERT` only;
   - `ALTER TABLE … ENABLE ROW LEVEL SECURITY` **and** `FORCE ROW LEVEL SECURITY`;
   - `CREATE POLICY tenant_isolation ON … FOR ALL TO hrms_app USING ("tenantId" = NULLIF(current_setting('app.tenant_id', true), '')) WITH CHECK (same)` — copy the `DO $ … $` block from an existing migration (e.g. `20261031100000_approvals`);
   - an immutability rule the spec calls for is a trigger in the same migration (see `forbid_ledger_change`, `approval_step_guard`).
3. **Scoped client:** add the model to `TENANT_SCOPED_MODELS` in `apps/api/src/lib/tenant-scope.ts` (a query on it without tenant context then throws). A platform-written model that carries a `tenantId` goes on the allow-list in `tenant-scope.int.test.ts` instead, with a reason.
4. **Isolation tests:** an isolation reader in `tenant-scope.int.test.ts` (the model-coverage guard fails otherwise), and the table in `TENANT_TABLES` in `rls.int.test.ts` (it fails if a table with a `tenantId` lacks RLS, force or a policy, or if the inventory and the database disagree).
5. **Factories:** seed one row per tenant in `seedAllModels()` (`apps/api/src/test-support/factories.ts`) so the leak sweep and `snapshotTenant()` cover it, and delete it in `deleteTenants()` in foreign-key order — ledger tables only through `deleteLedgerRows()`.
6. **Audit:** if the model is ever an audit `recordType`, register a name resolver with `registerRecordType()` in `apps/api/src/modules/settings/record-registry.ts` (a test fails on a `recordType` written without one).
7. **Protected columns** follow the field-protection rules below (encrypted column, keyed hash for lookups, masked display value).

## Database & Prisma

- Prisma for all database access — no raw SQL unless there is a measured reason, and then with parameter binding
- **Always `prisma migrate dev`** for schema changes, never `db push`
- Run `prisma migrate status` before committing to confirm migrations are in sync
- Production runs `prisma migrate deploy` before the app starts
- **`PunchLog` is append-only.** No update or delete code path may exist for it, ever. Since spec 23 the database enforces it as well: neither runtime role holds `UPDATE`/`DELETE` on `PunchLog` or `AuditLog`, and since spec 28 a trigger refuses row `UPDATE`/`DELETE` from every role, the schema owner included (and `TRUNCATE` is revoked). Test cleanup that must remove ledger rows uses `deleteLedgerRows()`.
- **Three database roles.** `DATABASE_URL_OWNER` (the schema owner) runs migrations only — `prisma7.config.ts` reads it; `DATABASE_URL` is `hrms_app` and `DATABASE_URL_PLATFORM` is `hrms_platform`, the runtime connections. `npm run db:provision-roles` sets the two runtime roles' passwords from those URLs after the RLS migration. Passwords live only in the environment.
- Multi-table operations run in one transaction — leave approval writes request + balance + audit together, or not at all
- Index anything you filter or sort on; a 300-employee month must not table-scan

## File storage (documents)

- **Bytes never pass through a product route.** The API issues an upload link (`POST /api/documents/upload-url`, 2 minutes, write-once) and a download link (`GET /api/documents/:id/download`, 60 seconds); the browser talks to the store directly. Everything goes through `StorageProvider` (`apps/api/src/lib/storage/storage-provider.ts`) — never the AWS SDK from a module.
- Keys are only `tenants/{tenantId}/employees/{employeeId}/{uuid}`; the provider refuses any other. The app deletes nothing from storage — a document is `removed` with a reason.
- A document is downloadable only once `clean`. The scan (`documents.scan` job) checks size, file signature and the `VirusScanner`; anything else is `quarantined`.
- `STORAGE_PROVIDER=local` (disk under `STORAGE_LOCAL_DIR`, links served by the API at `/storage/local/*`) is for development and tests and refused in production; `s3` is the default there.
- **Bucket set-up is a deployment task:** private, Block Public Access on, default encryption, versioning on, no lifecycle rule that deletes documents, CORS allowing `PUT` from the web origin with `Content-Type`, `If-None-Match` and `x-amz-server-side-encryption`; the API's credentials hold only `s3:PutObject` and `s3:GetObject` on `tenants/*`, from the host's secret store.

## Validation

- Zod for every input crossing a boundary
- Schemas live in `packages/shared` when both apps use them — one definition, not two that drift
- Validate on the **server** always; client validation is UX, not security
- Parse at the edge, then work with typed data inside

## Auth

- **No token in JS-readable storage** — no `localStorage`, no `sessionStorage`, no non-httpOnly cookie. Not for access tokens, not for refresh tokens.
- The web app never reads a token. It knows *who* the user is via `/api/auth/me`, never their credential.
- JWT payload is exactly `{ userId, tenantId, role }` — nothing the client can influence. `role` is the primary role (landing page, label) and carries no authority; never authorise from it
- Refresh tokens are stored hashed, rotated on use, and revoked as a family on reuse
- Permission checks go through `withTenant`'s resolved access (`can(access, permission)` in `src/lib/access/rbac.ts`, built per request from the user's `UserRole` grants); default grants are written only in `src/lib/access/role-templates.ts`. Never hardcode a role comparison in a route. A user's access is the union of their roles; a grant at a targeted scope (`department`/`branch`/`entity`) narrows to the assignment's target, and `team` follows the live `managerId` chain — never cache a team list
- Client-side role and module checks are cosmetic; the server re-checks everything

## Audit logging

- Every audited mutation calls `writeAudit()` **with the transaction client**, inside the same transaction as the change
- Action names are `noun.verb`: `attendance.correct`, `tenant_module.toggle`, `employee.update`
- Diffs record changed fields only, as `{ from, to }`
- A change that needs a reason (role administration, attendance corrections) passes it as `writeAudit`'s `reason` — it lands in `AuditLog.reason`, not inside the diff — and the API requires it with the shared `reasonSchema`
- Never log password hashes, tokens or full record dumps
- `writeAudit()` stamps `ip`, `userAgent`, `correlationId` and `source` from the request context (`lib/request-context.ts`) — callers never pass them. Background work runs inside `runAsJob()` so its rows say `job`. An audited model registers a name resolver with `registerRecordType()` (`modules/settings/record-registry.ts`); a test fails if a `recordType` is written without one
- Reading a protected value unmasked goes through `shapeFields()`/`recordSensitiveRead()` (one throttled `sensitive.read` row); a route dedicated to one field group uses `requireFieldAccess()` (403 plus a `sensitive.denied` row that commits even if the caller rolls back)

## Field protection

PRD §7 rule 1, spec 27. Code: `apps/api/src/lib/field-protection/`.

- **Field groups** are `salary`, `bank`, `statutory_id`, `medical`, `disciplinary` (`FIELD_GROUPS` in `packages/shared`). Each needs its own `field:<group>:read` / `field:<group>:write` permission; a general permission such as `employee:read` never includes them. `masked` scope shows the last four only.
- A protected column is listed in the field-protection registry (`field-protection-registry.ts`), stored as `EncryptedField` JSON (AES-256-GCM, bound to table, column and tenant) through `field-encryption.ts`, with a **keyed HMAC** beside it when it must be unique or searchable (`StatutoryIdentifier.valueHash`) and a masked display column (`accountLast4`). Never a plain-text copy.
- **Responses go through `shapeFields()`**: a field the caller may not read is *absent* (or masked), not `null` and not hidden by the UI. Reading a value unmasked records one throttled `sensitive.read` row (`recordSensitiveRead()`); a route dedicated to one group uses `requireFieldAccess()` (403 plus a `sensitive.denied` row).
- **Never log protected values** — not in the logger, not in an audit diff (`writeAudit` replaces registered fields with `[protected]`, `redactProtectedFields` in `audit.ts`; the logger redacts through `log-redaction.ts`), not in a job payload, not in a notification variable or email. Diffs record that a protected field changed, not its value.
- Ad-hoc access ("g" in the PRD matrix) is a `FieldGrant` row with a required reason, written through `field-grants-service.ts` — never a template grant.
- `apps/api/src/test-support/fixtures/field-protection.fixtures.ts` lists what each role may see; a new protected field adds its rows there.

## Background jobs

Spec 29. Code: `apps/api/src/jobs/`; worker entry `apps/api/src/worker.ts` (`npm run worker`, or `RUN_WORKER_IN_API=true`).

- **Enqueue inside the caller's transaction**: `enqueue(tx, …)` with the same `tx` that writes the change, so the job exists only if the change commits. Never `setTimeout`, a floating promise or work after `res.send()`.
- **Register once** with `registerJob(type, { schema, handler, idempotent: true, timeoutMs, maxAttempts?, onDead? })` in `jobs/handlers.ts`. `enqueue` refuses an unregistered type.
- **Zod payload**: validated on enqueue and again on run. Payloads carry ids, never protected values or secrets.
- **Idempotent handlers** — a job can run more than once (retry, or a worker died mid-job). Use an idempotency key (stored as `<tenantId|platform>:<key>`) for anything that must happen once, and make the handler check before it writes.
- A tenant job runs inside that tenant's context (`tenantTransaction`, RLS on); handlers never use `platformPrisma` (lint enforces it outside `queue.ts`, `runner.ts`, `scheduler.ts`, `health.ts`). Audit rows written by a job carry `source = job` (`runAsJob()`).
- A job that keeps failing lands in the dead-letter list (`/admin/jobs`); `onDead` records the final outcome where users can see it.

## Notifications

Spec 30. Code: `apps/api/src/lib/notify/`.

- **Send only through `notify(tx, …)`**, inside the caller's transaction, like `writeAudit` and `enqueue`. The in-app row is always written; email is a delivery row plus a `notification.email` job; nothing calls the `EmailProvider` from a route.
- **A type exists only in `notification-types.ts`** — its PRD id (`NT-xx`), owner, category, channels, priority, templates, `doNotSendWhen`, and the **whitelist of variables** its templates may use. A later module adds its own entry with its own spec.
- **No pay, bank or statutory variables.** Registration refuses a variable that names salary, bank, account, IFSC, PAN, Aadhaar, statutory, medical, disciplinary … (`forbiddenVariableReason`) or a protected field; emails link to the portal instead of carrying the data.
- Recipients are checked for tenant, status and preferences (mandatory categories ignore preferences) and, when the notice is about an employee, for being allowed to see that employee. Never notify by raw email address from a route.

## Approvals

Spec 37–39. Code: `apps/api/src/lib/approvals/`.

- A module submits with `submitApproval(tx, …)` in its own transaction and registers its source type once with `registerApprovalOutcome(sourceType, { onApproved, onRejected, onSentBack, onWithdrawn })`; the handlers run in the transaction of the final decision. Never write `ApprovalRequest`/`ApprovalStep` rows yourself.
- Approvers are resolved from the live hierarchy and are never the requester, their subordinate line, or an earlier step's approver; nothing auto-approves. Decided steps and closed requests are immutable (database triggers).

## Organization owner (OWN-1)

Amendment: `context/prd/amendments/OWN-1-organization-owner.md`. Code: `apps/api/src/lib/access/ownership.ts`.

- The owner is the company's initial Super Admin, recorded as `Tenant.ownerUserId`. The owner is **a login, not an employee**. Never identify the owner by the `super_admin` role, `User.role`, an employee code, an email or a name. Ask `isOrganizationOwner`, or read `access.owner`.
- Owner authority is already in `Access`: `buildAccess(owner: true)` gives every permission in `OWNER_PERMISSIONS` at `all`. A new permission key is the owner's automatically, unless it is personal self-service (add it to `PERSONAL_SELF_SERVICE_PERMISSIONS`) or reserved. Never write `if (owner)` in a route: check the permission as usual.
- Self-service reads `access.employeeId`, which is null for the owner. Never read `User.employeeId` to decide what a person may do for themselves.
- A write that changes a person's login (roles, overrides, status, sessions, second factor) or a person's employee record goes through `target-protection.ts` (`assertMayChangeUserAccount`, `assertMayChangeEmployeeAccount`, `assertMayAdministerUserRoles`). They refuse anyone but the owner acting on the owner, and anyone acting on a legacy owner record.
- Workforce lists, counts, pickers, rosters and bulk runs take their ids from `resolveVisibleEmployeeIds`, or add `workforceWhere(db)` to the `where`. By-id reads use `canReachEmployee`. Both leave out the owner's legacy employee record (`Tenant.legacyOwnerEmployeeId`, older tenants only).
- Owner notifications come from the audit row. A new meaningful action gets an entry in `RULES` in `lib/notify/owner-activity.ts`: `security: true` for roles, permissions, accounts, security settings, money and pay. Never call `notify()` for the owner yourself, and never put a protected value in `detail`.

## Time & timezone

A dedicated section because this is where subtle bugs live.

- **Store UTC. Always.**
- **Display in the tenant's timezone.** Never the server's, never the browser's.
- "Which date does this belong to" means the **tenant's** date. A punch at 00:30 IST belongs to that IST day, not the previous UTC day.
- All conversions go through one date utility — no ad-hoc `toLocaleString` calls scattered through components
- Shifts crossing midnight display a `+1` marker
- Never use bare `new Date()` for a business date without applying tenant timezone

## Error handling

- API returns a consistent shape: `{ error: { code, message } }`
- Error codes the UI depends on: `MODULE_LOCKED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`
- `MODULE_LOCKED` is distinct from `FORBIDDEN` so the UI renders the right state
- Never leak stack traces, SQL or internal messages to a response
- Auth failures are deliberately vague — wrong password and unknown email return the same thing
- Every successful mutation shows a toast; audited actions say so in the toast

## UI states

Every list and dashboard implements all five: `loading` · `empty` · `error` · `module-locked` · `403`

Use the shared state components. Do not hand-roll a spinner or an "Oops" message per screen.

## File organization

```
apps/web/src/
  app/[route]/page.tsx        Pages
  components/[feature]/       Feature components
  components/ui/              shadcn primitives
  lib/api-client.ts           Typed API client
  lib/                        Utilities
  types/                      Web-only types

apps/api/src/
  modules/[feature]/          routes.ts · service.ts · schema.ts
  middleware/
  lib/                        Infrastructure, shared by everything (below)
    access/                   Who may do what: rbac · access · scope · role-templates · role-guards · role-seed · sod · non-delegable · sensitive-permissions · primary-role
    field-protection/         Protected fields: field-protection · field-protection-registry · field-encryption(-provider) · field-grants-service
    notify/                   Notifications: notify · notification-types · notification-template · notify-role-change · email-provider
```

`lib/` itself keeps the infrastructure that nearly every module imports — `tenant-scope`, `audit`, `errors`, `prisma`, `env`, `load-env`, `tokens`, `cookies`, `request-context`, `route-guard`, `audit-actions`, `dates`, `csv`, `log-redaction`, `provision-roles`. A new file goes into a cluster only if it belongs with that cluster's files; do not add a fourth folder for one file.

Import direction inside `lib/`:

- `access/`, `field-protection/` and `notify/` may import the infrastructure files and each other where they already do (`notify → access`). Import by file; there are no `index.ts` barrels, because a barrel hides where a dependency really points and is how cycles get introduced.
- Infrastructure files do not import from a subfolder, with three known exceptions: `audit.ts` and `log-redaction.ts` → `field-protection/field-protection-registry.ts` (a leaf file whose only import is a type from `@hrms/shared`; it exists to keep `audit` and `field-protection` acyclic) and `route-guard.ts` → `access/rbac.ts` (a type-only `Permission` import). Any other infrastructure → subfolder import means the file is in the wrong place — move one of them, don't add an exception.
- The only `lib/` → outside-`lib/` import is `notify/notify.ts → jobs/enqueue.ts` (notifying enqueues email jobs; `notify` does not import the job handlers).
- `eslint.config.mjs` matches import text, not paths: it bans `appPrisma`/`platformPrisma` by the specifier `prisma.js` at any depth, and lists `src/lib/access/scope.ts` as tenant code by path. Moving either file means updating the config and `lint-boundaries.test.ts` in the same commit.

## Naming

- Components: PascalCase (`EmployeeTable.tsx`)
- Files: match the component name, or kebab-case for non-components
- Functions and variables: camelCase
- Constants: SCREAMING_SNAKE_CASE
- Types and interfaces: PascalCase, no `I` prefix
- Database models: PascalCase singular (`AttendanceDay`); columns camelCase
- Permission keys: `resource:action` (`employee:read`)
- Audit actions: `noun.verb` (`employee.update`)
- Module codes: snake_case (`core_hr`) — these match the database, do not "tidy" them

## Testing

- Vitest for unit tests — services, middleware and utilities. Not components.
- Test files live next to source: `service.test.ts`
- Fixtures and other test-only helpers live in `apps/api/src/test-support/` (`fixtures/` for data), never beside the code they test — the build compiles everything in `src/` that is not excluded, and `src/build-contents.test.ts` fails if a test-only file reaches it
- `npm run test` (single run), `npm run test:watch`
- `vi.mock()` for external dependencies; `vi.useFakeTimers()` for time-dependent logic
- **Required test coverage, not optional:** tenant isolation, RBAC scope resolution, module gating, attendance processing idempotency, refresh-token rotation and reuse
- **Tests are named by PRD requirement ID** where one applies (`it("AC-01: …")`, `describe("PLT-006 …")`), and `context/prd-traceability.md` lists the test file for each ID; `node scripts/verify-traceability.mjs` (spec 42) fails when a Done row's test file is missing or none of its cited files contains the ID.
- **Integration tests** are `*.int.test.ts` under `apps/api/src/integration/`, run with `npm run test:integration` against a Postgres 18 the runner starts on your own machine (`embedded-postgres`; nothing to install or configure). They use the real app, guards and Prisma — never mocks — connected as `hrms_app` and `hrms_platform` exactly like production, with the owner connection used only by the factories and clean-up (`ownerPrisma`). Helpers live in `apps/api/src/test-support/`. `npm run test` stays database-free. **Which mode when:** `npm run test:integration` (embedded) every day and before every commit. `npm run test:integration:neon` (`TEST_DB=neon`, the dedicated Neon test branch; needs `DATABASE_URL_TEST`, `DATABASE_URL_TEST_APP`, `DATABASE_URL_TEST_PLATFORM` and `TEST_DB_ALLOWED_HOST`, and the runner refuses to start otherwise) once before merging a spec that touches migrations, row-level security, `tenant-scope.ts`/transaction handling or anything about the connection pooler — Neon sits behind a pooler and has a different owner role, which embedded cannot show — and now and then otherwise; that spec's History line says which mode was run. The suite files never branch on the mode.
- **Embedded harness details** (`apps/api/src/test-support/embedded-db.ts`, fix 02): the runner starts Postgres 18 from `embedded-postgres` in `apps/api/.test-db/` on `127.0.0.1:54329`, runs `migrate deploy`, provisions `hrms_app`/`hrms_platform`, and stops it afterwards. To run two suites side by side (another worktree, a second agent) isolate them with **`TEST_DB_PORT`** (another port) and **`TEST_DB_DIR`** (another data directory — it must be a `.test-db*` folder directly under `apps/api/`; anything else is refused, so it can never point at `.dev-db/`). A damaged data directory is fixed by using a fresh `.test-db-*` folder, not by deleting someone else's.
- **The runner's exit code is reliable** (spec 42): `embedded-postgres` used to call `process.exit(0)` on shutdown and mask a failing run; `global-setup.ts` now keeps a failure code that vitest already set. A red suite exits non-zero, which CI (`.github/workflows/ci.yml`) relies on. Don't reintroduce an explicit `process.exit` in test support.
- Integration tests never mock the database, the guards or the clients; a test that needs time uses fixed dates or fake timers, and every row it creates goes through the factories so `cleanupCreated()` can remove it.
- **A new route must be added to `ROUTE_CASES` in `apps/api/src/test-support/route-cases.ts`** — the isolation sweep fails, naming the route, until it is. Give it an `own` case, a `foreign` case if it takes an id, and `foreignRefs` if its body carries ids.
- **A new tenant-scoped model** follows the checklist under Multi-tenancy (`TENANT_SCOPED_MODELS`, isolation reader, `TENANT_TABLES`, factories).
- **A new permission** needs an entry in `PERMISSION_ROUTES` (`route-cases.ts`; `null` until a route enforces it), a decision in `role-templates.ts` for each of the 13 templates, and agreement with the PRD matrix fixture (`prd-role-matrix.fixture.ts`) — `prd-matrix-gate.test.ts` and `role-template-matrix.int.test.ts` fail on drift unless the deviation is a named exception.

### Spec 42 gates — every new or changed mutation route

A `POST`/`PUT`/`PATCH`/`DELETE` route is not done until all three are in the same commit:

1. **Audit ledger** — an entry in `AUDIT_ROUTE_REVIEWS` (`apps/api/src/test-support/audit-route-registry.ts`, keyed `"METHOD /api/path/:param"`):
   - `AUDITED` — names the service that calls `writeAudit`, the action(s) (`noun.verb`, alternatives with `|`), the record type, and an integration test file that asserts the action as a string literal (`audit-completeness.int.test.ts` or the module's own suite); or
   - `EXPLICITLY_EXEMPT` — with the reason it writes no audit row and the PRD reference. Sensitive classes (roles, pay, bank, statutory identifiers, policies, approval chains, delegations, MFA, documents) are never exempt.
   `audit-route-registry.test.ts` fails on a mounted mutation route missing from the list, and on an `AUDITED` entry whose service or test does not contain the action it claims.
2. **Isolation sweep** — its `ROUTE_CASES` entry in `route-cases.ts` (above).
3. **OpenAPI** — its `describeRoute()` entry in `modules/<name>/openapi.ts` with the guard it actually enforces (see Express API).

Read routes need 2 and 3. `npm run test`, `npm run test:integration`, `npm run lint` and `npm run build` must all pass before asking to commit.

## Git & commits

- One branch per feature or fix: `feature/[name]` or `fix/[name]`
- Conventional commit messages: `feat:`, `fix:`, `chore:`, `refactor:`, `test:`
- One feature or fix per commit — keep them focused
- **Never** put "Generated with Claude" in a commit message
- **Do not commit without permission**, and not until `npm run build` and `npm run test` both pass
- Delete the branch after merging

## Code quality

- No commented-out code
- No unused imports or variables
- Functions under 50 lines where practical
- No `console.log` in committed code — use the logger
- Comments explain *why*, never *what*. If the code needs a comment to say what it does, rename things instead.

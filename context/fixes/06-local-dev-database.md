# Fix — Run the development database on a local embedded Postgres

## Overview

`npm run dev` talks to a Neon database in Singapore (`ap-southeast-1`). From a developer laptop one round trip costs about 80 ms, and since spec 23 every `tenantPrisma` query is its own small transaction (`BEGIN` → `set_config('app.tenant_id')` → query → `COMMIT`), so one query is about four round trips (~300 ms) and a page that runs several queries one after another takes seconds. The queries are not slow; the distance is. Fix 02 took the network out of the integration suite; this fix does the same for development.

The dev database moves to a real Postgres **on the developer's own machine**, run from the `embedded-postgres` package the integration suite already uses (no Docker, no installer). **Production stays on Neon**: there the API is deployed in the same region as the database, so a round trip is ~1–2 ms and this problem does not exist.

**Depends on:** fix 02 (the embedded server, its lifecycle code and the version pin), 22 (the safety rules), 23 (the roles and RLS the dev database must reproduce)

## Problem

| | |
|---|---|
| TCP connect from the dev laptop to the Neon dev endpoint (measured 2026-11-02) | 79–99 ms |
| Round trips per `tenantPrisma` query (`tenant-scope.ts`) | 4 |
| Cost per tenant query from the laptop | ~300 ms |
| Same query against a Postgres on `127.0.0.1` | well under 5 ms |

## Requirements

### Decision to record

- Development moves off Neon; **production and the `test:integration:neon` check stay on Neon.** This is a change to the documented stack (CLAUDE.md, `project-overview.md` §5), so it is logged in `context/decisions-made.md` as "Fix 06" before any code changes. No PRD requirement is affected.
- The Neon dev branch is **not deleted** by this fix. Whether to keep it is the owner's decision later.
- Dev data on Neon is **not copied**. The local database starts from `migrate deploy` + `db:seed`, like a fresh checkout.

### One server per purpose

- The dev server is a **separate** embedded Postgres from the test one: its own data directory **`apps/api/.dev-db/`** (add to `.gitignore`), its own fixed port **`54328`**, database **`hrms_dev`**, listening on `127.0.0.1` only. The test server keeps `.test-db/`, `54329` and `hrms_test` unchanged.
- Reason: the integration runner truncates every table and stops its server when it finishes. Sharing one server or one data directory would wipe or stop the dev database.
- Same Postgres major as the tests and as Neon (**18**). The existing `EXPECTED_PG_MAJOR` check and the "data directory created by another major" check apply to `.dev-db/` too.

### Commands

One script, `npm run db:local -- <action>` (root `package.json`, implemented under `apps/api/src/dev-support/`):

| Action | What it does |
|---|---|
| `start` | Initialises `.dev-db/` on first use, starts the server **in the background** (it keeps running after the command returns), and on first start also creates `hrms_dev`, runs `prisma migrate deploy` as the owner, runs `provisionRoles()` and runs the seed. Idempotent: if our server is already running it only says so. |
| `stop` | Stops the server cleanly (`pg_ctl stop -m fast`). No-op if it is not running. |
| `status` | Whether it is running, on which port, the Postgres version and the data directory. Never prints a URL or password. |
| `reset` | Asks for confirmation (`--yes` skips it), stops the server, deletes `.dev-db/` and runs `start` again (fresh migrate + seed). |

- **`npm run dev` runs `db:local start` first**, then the existing three processes. It does not stop the database on exit, so restarting `npm run dev` does not restart Postgres. `npm run db:local -- stop` stops it.
- After first start, schema changes keep using `npm run db:migrate` (`prisma migrate dev`), now against the local owner connection. The superuser can create Prisma's shadow database itself.
- Running in the background means using `pg_ctl start` from the platform package (as `embedded-db.ts` already does for `stop`), not `EmbeddedPostgres.start()`, which ties the server to the Node process. Initialisation still goes through the package's `initialise()` with the same `INITDB_FLAGS` (UTF8, builtin `C.UTF-8`), so ordering matches Neon and the tests.
- Server flags: the same as the test server **except** durability. `fsync`, `synchronous_commit` and `full_page_writes` stay **on**, because dev data is kept for weeks and a laptop crash must not corrupt it. Server log goes to `apps/api/.dev-db/server.log`, not the terminal.

### Where the connection comes from

- `.env` stays the single source of truth. The script reads `DATABASE_URL_OWNER`, `DATABASE_URL` and `DATABASE_URL_PLATFORM` and takes the port, database name and passwords from them. Nothing about the dev server is hard-coded except the defaults shown in `.env.example`.
- **Guard:** `start`/`reset` refuse to run, with a message that names the variable, unless all three URLs have host `127.0.0.1` or `localhost`, the same port and the same database. That way the script can never initialise, migrate or seed against Neon by mistake. `reset` also refuses if `NODE_ENV=production`.
- `.env.example` carries the local URLs with `CHANGE_ME_*` password placeholders; `npm run setup:local` replaces them with generated local-only passwords (the server only listens on `127.0.0.1`). The snippet below uses synthetic test values, not real credentials. The Neon form stays in a comment for anyone who still needs it:
  ```
  DATABASE_URL=postgresql://hrms_app:synthetic-test-app-password@127.0.0.1:54328/hrms_dev
  DATABASE_URL_PLATFORM=postgresql://hrms_platform:synthetic-test-platform-password@127.0.0.1:54328/hrms_dev
  DATABASE_URL_OWNER=postgresql://postgres:synthetic-test-owner-password@127.0.0.1:54328/hrms_dev
  ```
- The owner password from `DATABASE_URL_OWNER` is the superuser password given to `initdb`. Changing it after `.dev-db/` exists has no effect; `status` says so if it cannot log in, and the fix is `reset`.

### Integration-test safety rule 2 (must change, must not weaken)

Today rule 2 refuses a test database whose **hostname** equals any non-test `DATABASE_URL*` hostname. Once dev is on `127.0.0.1:54328`, the embedded test server (`localhost:54329`) only gets past this check if the spellings `127.0.0.1` and `localhost` happen to differ. A check that passes only because of spelling protects nothing. Fix 02 saw this coming and deferred it ("record it as an open question if it ever matters"). It matters now.

- Rule 2 compares **endpoints**: normalised host + port (default `5432`). `localhost`, `127.0.0.1` and `::1` count as the same host. Two URLs on the same endpoint are refused even if their database names differ, because the runner truncates and owns the whole server.
- Everything else about the five rules stays as it is. Rule 3 (`TEST_DB_ALLOWED_HOST`) still names a hostname, and the embedded mode still sets it to `localhost`.
- Unit tests (no database):
  - embedded test URLs pass when dev is `127.0.0.1:54328`, and also when dev is `localhost:54328`;
  - they are refused, naming rule 2, when any non-test `DATABASE_URL*` is `localhost:54329` or `127.0.0.1:54329`, or `[::1]:54329`;
  - the Neon-host cases and every existing rule 1–5 test still pass, unchanged unless they asserted the old hostname-only wording.
- Log the change in `decisions-made.md` under Fix 06 and close the open question Fix 02 left.

### Sharing code with the test server

- The lifecycle helpers in `test-support/embedded-db.ts` that both servers need (`pgCtlPath`, the "is this our server" check, stale `postmaster.pid` recovery, the version and data-directory-major checks) move to one module parametrised by data directory, port and credentials. The integration runner's behaviour does not change, and fix 02's tests still pass untouched.
- `embedded-postgres` stays a **devDependency** of `apps/api`. No production code, and nothing reachable from `apps/api/src/server.ts` / `worker.ts`, imports it. Production builds never start a database.

### What does not change

- `apps/api/src/lib/prisma.ts`, `tenant-scope.ts` and the RLS migration. The `maxWait`/`timeout` that exist for Neon's pooler stay as they are, because production still needs them.
- The integration suite, both modes, its port, data directory and timeouts.
- The 4-round-trips-per-query cost (the spec 23 item in `todos.md` stays open). This fix makes each round trip cheap; it does not remove any.

### Docs

- `CLAUDE.md`: Tech stack line ("Neon Postgres" → production on Neon, development on a local embedded Postgres) and the Commands section (`db:local start/stop/status/reset`, `npm run dev` starts it, the first start downloads nothing new but runs migrate + seed).
- `context/project-overview.md` §5: the same split, so code and overview do not disagree (guardrail #19).
- `.env.example` as above.
- `context/decisions-made.md`: "Fix 06" section: dev off Neon, separate server from tests, durability flags on, rule 2 now compares endpoints.
- `context/todos.md`: whether to delete the Neon dev branch; deploying the API in Neon's region (`ap-southeast-1`) as a production requirement.

## Notes

### Why embedded-postgres and not Docker

Docker is not installed on the dev machine. `embedded-postgres` already ships Postgres 18 with `npm ci`, the integration suite already runs on it, and a new developer needs nothing beyond `npm ci`. Tests and dev then run on the same build of the same engine. If the project later needs other local services (Redis, an S3 stand-in), moving to Docker Compose only means changing the three URLs.

### Risks to check during implementation, not assume

- That a server started with `pg_ctl start` from the platform package keeps running after the Node process exits, on Linux and Windows, and that `stop` finds it again by data directory.
- That `embedded-postgres` `18.4.0-beta.17` is stable enough for a long-lived data directory. If it is not, stop and report; Docker is the fallback.
- That `prisma migrate dev` works against the superuser owner with no explicit shadow database URL.
- That the seed and `provisionRoles()` need no change for a local host.
- That `package-lock.json` (already modified on `main`) has the Linux platform package; confirm a clean `npm ci`.

### Out of scope

- Moving production off Neon.
- Copying data from the Neon dev branch.
- Reducing round trips per request (`tenantTransaction` per request, `Promise.all`). That is a separate fix.
- Docker or Docker Compose.
- Any change to the integration suite beyond the shared helpers and rule 2.

## Testing

1. On a clean checkout with the `.env.example` values: `npm ci`, then `npm run dev` initialises `.dev-db/`, migrates, provisions roles, seeds, and the app starts. Logging in as a seeded user works in the browser.
2. Browser walkthrough of a few pages that were slow before (employees list, employee detail, approvals). Record rough load times before and after.
3. Stop `npm run dev` and start it again: Postgres is not restarted and the data is still there. `db:local stop`, then `status` reports stopped and no `postgres` process is left. `start` again: same data.
4. Kill the server process by hand (`kill -9`), then run `db:local start`: it recovers from the stale `postmaster.pid` and the data is intact.
5. With `DATABASE_URL_OWNER` pointed at a Neon host, `db:local start` and `reset` refuse, naming the variable, and make no connection. A busy port 54328 fails with a message naming the port.
6. `db:local reset` without `--yes` asks first; with `--yes` it rebuilds and reseeds.
7. `npm run db:migrate` creates and applies a throwaway migration locally (then discard it). `prisma migrate status` is clean.
8. RLS is live on the dev database: a raw `SELECT count(*) FROM "Employee"` as `hrms_app` without `app.tenant_id` returns 0.
9. While the dev server is running, `npm run test:integration` runs on its own server (`54329`), passes, and leaves the dev data untouched (row counts before and after).
10. Rule 2 unit tests as listed above; every other safety test unchanged and green.
11. `git status` shows `.dev-db/` ignored and no secret added. `npm run build` output and the API bundle do not reference `embedded-postgres`.
12. `npm run test`, `npm run lint`, `npm run build` and `npm run test:integration` pass. `npm run test:integration:neon` runs once before merge, because rule 2 changed.

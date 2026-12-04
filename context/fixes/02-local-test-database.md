# Fix — Run the integration suite on a local embedded Postgres

## Overview

`npm run test:integration` runs the real Express app against a Neon test branch in Singapore. Every database round trip from a developer laptop costs about 80 ms, and one API request is about 9 round trips (row-level security makes each statement its own small transaction), so a request takes about a second. The suite has grown to ~470 tests and now takes **~37 minutes single-worker (~15 minutes with two workers, when it does not stall)**. Tests that make ten or more sequential requests sit right at the 30 s timeout, so which ones fail changes from run to run, and a slow Neon day turns the whole run red. Roughly half of a working session goes on waiting for it.

This fix runs the suite against a real Postgres **on the developer's own machine**, started and stopped by the test runner itself, using the `embedded-postgres` npm package (no Docker, no installer). The Neon test branch stays, as the slower pre-merge check.

**Depends on:** 22 (the harness), 23 (the roles and RLS it must reproduce)

## Problem

Measured on 2026-10-21, same code, same machine:

| | |
|---|---|
| Round trip to the Neon test branch (`select 1`) | 72–91 ms |
| Round trips per tenant API request (spec 23) | about 9 |
| Full suite, two workers | 872 s, 13 failed (timeouts and stalls), 157 skipped by failed `beforeAll`s |
| Full suite, one worker | 2,229 s, 12 failed (all but one a 30 s timeout) |
| Same six failing files rerun with a 180 s timeout | 241 of 245 passed; the one other failure passed alone |
| A single file, e.g. `org-structure` (22 tests) | 280–350 s |

Nothing in the failing tests was wrong; they ran out of clock. Every spec that adds tests makes this worse. The fix is to take the network out of the loop, not to raise timeouts.

## Requirements

### Dependency

- Add `embedded-postgres` as a **devDependency of `apps/api`, exact-pinned** (no `^`), per the repo's pinned-versions rule.
- **Its bundled Postgres major must equal Neon's, which is 18** (`select version()` on the test branch reports 18.6). Verify the published `embedded-postgres` builds before anything else. If there is no 18.x build, **stop and report** — do not run the suite on a different major, because RLS, `FORCE`, trigger and error-class behaviour are exactly what these tests check.
- It installs its binary through per-platform optional packages. Confirm a clean `npm ci` works on Windows (the dev machine) and that the lockfile contains the platform packages the team uses; note any other platform in the decision log rather than guessing.
- No production code imports it. It is reachable only from `apps/api/src/test-support/` and the vitest config.

### Two modes, one switch

- `npm run test:integration` runs in **embedded mode** (the new default).
- `npm run test:integration:neon` runs exactly as it does today against the Neon test branch (`DATABASE_URL_TEST*` from `.env`). Add it to `apps/api/package.json` and the root `package.json`.
- The mode is chosen by one variable, `TEST_DB=embedded|neon` (default `embedded`), read in one place. An unknown value is an error naming the allowed ones.
- Both modes run the same specs, the same `route-cases.ts` and the same assertions. Nothing in a `*.int.test.ts` file may branch on the mode.

### Embedded lifecycle (`test-support/embedded-db.ts`, used by `global-setup.ts`)

- Start before the safety check and before `migrate deploy`; stop in the global teardown **and** on `SIGINT`/`SIGTERM`/uncaught exit of the runner, so a failed or interrupted run leaves no `postgres` process behind.
- Data directory `apps/api/.test-db/` (add to `.gitignore`), **kept between runs** so only the first run pays for `initdb` and the binary download. The global setup already truncates every table except `_prisma_migrations` and `Module`, so a reused directory starts every run empty of data.
- A killed run can leave a stale `postmaster.pid`. The next start must detect and recover from it (stop or clear the stale server) or fail with a message that says what to delete — never hang.
- Listens on `127.0.0.1` only, fixed port **54329** (override with `TEST_DB_PORT`). If the port is taken by something that is not this runner's server, fail with a message naming the port and the variable.
- Superuser `postgres` is the "owner" connection (`DATABASE_URL_TEST`). It bypasses RLS like Neon's owner, which is what the factories and cleanup rely on. The database is `hrms_test`.
- The two runtime roles are created by the **existing migration**, not by this code; `provisionRoles()` gives them passwords exactly as it does on Neon. The passwords are fixed, throwaway, local-only strings defined once in `embedded-db.ts` — not read from `.env`, not secrets, never used by anything that is not this server.
- After start, assert `show server_version_num` is major 18 and fail loudly otherwise (an `EXPECTED_PG_MAJOR` constant next to the dependency pin).

### Env wiring

- `global-setup.ts` (main process) and `setup-env.ts` (each worker, before any app import) must agree on the three URLs without relying on environment inheritance: both derive them from the constants in `embedded-db.ts`. `setup-env.ts` keeps its current order — resolve the URLs, run `assertSafeTestDatabase`, only then overwrite `DATABASE_URL*` — and still sets `TRUST_PROXY_HOPS=0`.
- In embedded mode the three test URLs and `TEST_DB_ALLOWED_HOST` come from the module, so a developer with **no** `DATABASE_URL_TEST*` in `.env` can run the suite. In `neon` mode nothing changes.
- The runner prints which mode and host it is using, as it prints the host today. Never print a URL or password.

### Safety (must not weaken)

- `assertSafeTestDatabase()` and its five rules stay as they are and run in both modes. Embedded mode passes them honestly: its host (`localhost`) differs from the dev database's, and `TEST_DB_ALLOWED_HOST` names it.
- Rule 2 compares hostnames, not ports. If a developer ever points the **dev** database at `localhost`, the runner will (correctly) refuse embedded mode, because the two would share a hostname. Do not "fix" that by comparing ports in this change; document it, and record it as an open question if it ever matters.
- Unit tests (no database): the embedded URLs pass the safety check against a realistic `.env` (dev on a Neon host); the same URLs are refused when any non-test `DATABASE_URL*` is `localhost`; every existing rule test still passes untouched.

### What does not change

- No test timeout is raised, none is removed, and no assertion is edited to suit the new mode.
- `maxWorkers` stays at 2. A local database could take more, but changing it is a separate measurement.
- `deleteLedgerRows()`, `withFailingAudit()` and the owner client work the same against either server; do not special-case them.
- The development database, `npm run dev` and the seed stay on Neon.

### Docs

- `CLAUDE.md` Commands section: the default is now local, how to run the Neon check, and that the first run downloads Postgres.
- `.env.example`: `TEST_DB` and optional `TEST_DB_PORT`, and a note that `DATABASE_URL_TEST*` is now needed only for `test:integration:neon`.
- `context/coding-standards.md` testing section: when to run which mode (below).
- `context/decisions-made.md`: a "Fix 02" section for the judgement calls.
- `context/todos.md`: record what the Neon check still covers that embedded does not, and that the 9-round-trip cost on the dev database is unchanged (the existing spec 23 item stays open).

## Notes

### When each mode runs

- **Embedded:** every day, before every commit, in place of the old command.
- **Neon (`test:integration:neon`):** once before merging a spec that touches **migrations, row-level security, `tenant-scope.ts`/transaction handling, or anything about the connection pooler**, and otherwise now and then. Neon runs behind a pooler and with a different owner role; those are the differences embedded cannot show. The History line for such a spec states which mode was run.
- On a slow Neon day the Neon run may still need a longer timeout. That is acceptable for a check that runs occasionally; it is not acceptable for the one run per commit.

### Why not the alternatives

- **Docker or an installed Postgres:** same speed, but every developer has to install and keep something running, and the runner could not start and stop it itself. The package gives the same engine with no setup.
- **A Neon project in a nearer region:** helps, but the region cannot be changed on an existing project and the latency would still be tens of ms per round trip.
- **Fewer round trips per request:** worth doing (`todos.md`, spec 23) but it is a change to the tenant gate, not to the tests, and it would still leave the harness's own setup and teardown on the network.

### Risks to check during implementation, not assume

- That `embedded-postgres` publishes an 18.x build and that its Windows binary starts without administrator rights.
- That `CREATE ROLE ... BYPASSRLS` (spec 23's migration) succeeds under the embedded superuser — it should, since `initdb`'s user is a superuser.
- That row-level security behaves identically for the owner: on Neon `neondb_owner` carries `BYPASSRLS`; here the superuser bypasses even `FORCE ROW LEVEL SECURITY`. The `rls.int.test.ts` assertions about the owner must still hold; if one encodes a Neon-specific fact, stop and decide rather than loosen it.
- That the trigger error text and `permission denied` messages match, since `audit-v2.int.test.ts` asserts on them.

### Out of scope

- Running the **development** server against a local database.
- Reducing the per-request round trips.
- A CI pipeline.
- Changing the number of workers, or any test's content.

## Testing

1. With **no** `DATABASE_URL_TEST*` in `.env`, `npm run test:integration` starts a local Postgres, applies every migration, runs the whole suite and stops the server; no connection is made to Neon (confirm, e.g. with the network blocked or the Neon variables set to invalid hosts)
2. The full suite passes in embedded mode on **two consecutive runs**, with **no test near the 30 s limit**; record both wall-clock times (target: under 10 minutes) next to the old 37 minutes
3. Afterwards no `postgres` process is left — after a green run, after a failing run, and after Ctrl+C mid-run; and starting again after a killed run recovers from the stale `postmaster.pid`
4. A busy `TEST_DB_PORT` fails with a message naming the port and the variable
5. The embedded server reports Postgres major 18, and the runner refuses another major
6. `npm run test:integration:neon` behaves exactly as before: same safety rules, same Neon test branch, same results (the same failures, if any, as on `main` that day)
7. Safety unit tests: embedded URLs pass; a non-test `DATABASE_URL*` on `localhost` is refused naming rule 2; every existing rule-1-to-5 test is unchanged and green
8. Spot checks that the Neon-specific assertions still mean something: `rls.int.test.ts` (roles and owner), `audit-v2.int.test.ts` (trigger and `permission denied` text), `isolation.int.test.ts` (the route sweep) pass in embedded mode without edits
9. A clean `npm ci` works; `git status` shows `.test-db/` ignored; no secret is added to the repo
10. `npm run test`, `npm run lint` and `npm run build` pass; `prisma migrate status` is clean on the dev database

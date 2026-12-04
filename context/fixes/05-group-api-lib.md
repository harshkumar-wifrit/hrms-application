# Fix — Group `apps/api/src/lib` into three cohesive folders

Branch: `fix/group-api-lib`

## Overview

`apps/api/src/lib/` holds 64 files in one flat folder — 38 sources and 26 tests — mixing request plumbing, access control, field protection, notifications, audit and infrastructure. Names carry the grouping (`role-*`, `field-*`, `notif*`), but nothing enforces it, every spec adds a few more files, and specs 31–42 (auth hardening, MFA, policy versioning, approvals, documents, import) will add more.

This fix moves **only the three cohesive clusters** into subfolders — `lib/access/`, `lib/field-protection/`, `lib/notify/` — and leaves the shared infrastructure (`prisma`, `tenant-scope`, `audit`, `errors`, `env`, …) where it is, because those are imported from 20–60 files each and moving them buys nothing. It is a pure move: no behaviour change.

It is deliberately the **lowest-urgency** of the three structure fixes. It is worth doing now only because `main` is clean and no spec is in flight; each later spec makes it more expensive (more import lines, more path references in docs).

**Depends on:** 03 (the fixtures leave `lib/` first, so their paths are updated once). Independent of 04.
**PRD:** none (repo hygiene)

## Problem

### What is and is not a problem

Verified on `main` (2026-10-23) with a script over the non-test import graph (97 files):

- **No import cycles.** `field-protection-registry.ts` exists precisely to keep `audit.ts` ↔ `field-protection.ts` acyclic, and it works.
- **One upward dependency from `lib/`:** `lib/notify.ts → jobs/enqueue.ts`. This is the intended direction (notifying enqueues email jobs; `jobs/handlers.ts` calls back into `modules/notifications`, which imports `lib/notify`, but `notify` does not import the handlers). Not a defect; leave it.
- So this is a **navigation and growth** problem, not a correctness one. Do not describe it as anything else in commits or docs.

### The clusters (after fix 03 removes the 3 fixtures: 61 files → 35 move, 26 stay)

| Folder | Source files | Tests |
|---|---|---|
| `lib/access/` | `rbac`, `access`, `scope`, `role-templates`, `role-guards`, `role-seed`, `sod`, `non-delegable`, `sensitive-permissions`, `primary-role` | `rbac`, `scope`, `role-templates`, `role-guards`, `sod`, `non-delegable`, `sensitive-permissions` |
| `lib/field-protection/` | `field-protection`, `field-protection-registry`, `field-encryption`, `field-encryption-provider`, `field-grants-service` | `field-protection`, `field-encryption`, `field-grants-service` |
| `lib/notify/` | `notify`, `notification-types`, `notification-template`, `notify-role-change`, `email-provider` | `notify`, `notification-types`, `notification-template`, `notify-role-change`, `email-provider` |

**Stay in `lib/`** (infrastructure and cross-cutting; importer counts in brackets): `tenant-scope` (59), `audit` (39), `errors` (37), `prisma` (20), `env`, `load-env`, `tokens`, `cookies`, `request-context`, `route-guard`, `audit-actions`, `dates`, `csv`, `log-redaction`, `provision-roles` and their tests (plus `device-health.test.ts` and `module-status.test.ts`, which test `@hrms/shared` — decision 14 — and belong to neither cluster).

### Why this is riskier than it looks — what a plain move would silently break

1. **~352 relative import lines and ~60 `vi.mock("…")` strings.** `tsc` checks the imports. It does **not** check `vi.mock` paths. A `vi.mock("../../lib/audit.js", …)` whose target moved still "works": Vitest registers a mock for a path nothing imports, the real module loads un-mocked, and a test that asserts "not called" or "returns X" can pass for the wrong reason. This needs its own check (Requirements → Verification).
2. **The tenant-isolation lint rule matches import *text*, and does not see these files.** `apps/api/eslint.config.mjs` bans `platformPrisma`/`appPrisma` with the pattern `**/lib/prisma.js`, and applies the tenant-code rules to `src/lib/scope.ts` by path. Probe (2026-10-23, `eslint.lintText`):

   | File | Imports | Result |
   |---|---|---|
   | `src/modules/core-hr/x.ts` | `../../lib/prisma.js` | blocked ✔ |
   | `src/lib/scope.ts` | `./prisma.js` (what it would really write) | **allowed** ✘ (already today) |
   | `src/lib/access/scope.ts` | `../prisma.js` (after the move) | **allowed** ✘ |

   `lint-boundaries.test.ts` passes today only because it feeds `scope.ts` the specifier `../lib/prisma.js`, which that file would never use. So (a) the rule has a pre-existing hole for anything inside `lib/`, and (b) moving `scope.ts` one level deeper changes its path in the rule's `files` list **and** its import text. Multi-tenancy is the highest-severity concern in this codebase; this must be fixed in the same change, not noticed later. No current `lib/` file would trip a tightened rule (checked: only `audit.ts` imports `platformPrisma` and only `tenant-scope.ts` imports `appPrisma`; the first is not under the tenant-code rule, the second is exempted).
3. **Files outside `apps/api/src` import from `lib/`:** `prisma/seed.ts` (`role-seed`, `role-templates`) and `prisma/provision-roles.ts` (`provision-roles`, which stays). `tsc` for `apps/api` does not compile `prisma/`; run `npx tsc --noEmit` on it or execute `npm run db:seed` to verify.
4. **Documentation path references** in living docs (below).

## Requirements

### Move

- Use `git mv` for every file so history follows. One commit, but do the clusters one at a time and run `tsc --noEmit` between them.
- Folders: `lib/access/`, `lib/field-protection/`, `lib/notify/`. **No `index.ts` barrels** inside them — import by file, as today. Barrels hide where a dependency really points and are how cycles get introduced.
- Import-direction rule to keep (and to write down in `coding-standards.md`): `access/`, `field-protection/` and `notify/` may import the infrastructure files that stay in `lib/` and each other where they already do (e.g. `notify → access`); nothing in the infrastructure files may import from a subfolder, **except** the existing, intended `audit.ts → field-protection/field-protection-registry.ts`. If any other infrastructure → subfolder import appears while moving, stop and report it — it means a file was classified wrong.
- Update every importer: `modules/**`, `middleware/**`, `jobs/**`, `openapi/**`, `test-support/**` (including the fixtures moved by fix 03), `integration/**`, `worker.ts`/`index.ts`/`app.ts`, and `prisma/seed.ts`.
- Update `vi.mock(...)`, `vi.importActual`, `importOriginal<typeof import("…")>` and any other string path (e.g. `employee-service.test.ts` uses `typeof import("../../lib/scope.js")`).

### Lint boundary (must not weaken; ideally strengthens)

- `apps/api/eslint.config.mjs`: change `src/lib/scope.ts` in the tenant-code `files` list to `src/lib/access/scope.ts`; make the `appClient` / `platformClient` import patterns match the module **regardless of how deep the importer is**, i.e. cover `./prisma.js` and `../prisma.js` as well as `**/lib/prisma.js` (e.g. add a `regex` pattern for `(^|/)prisma\.js$`, or the explicit relative forms). Keep the existing messages.
- `lint-boundaries.test.ts`: update the moved paths; replace the unrealistic `../lib/prisma.js` snippets for files under `src/lib/` with the specifier the file would really use; add cases: `src/lib/access/scope.ts` importing `platformPrisma` from `../prisma.js` is an error, `src/lib/access/scope.ts` importing `appPrisma` is an error, `src/lib/tenant-scope.ts` importing `appPrisma` from `./prisma.js` is still allowed, `src/lib/audit.ts` importing `platformPrisma` from `./prisma.js` is still allowed.
- Show the new test fails against the **old** eslint config (revert the config temporarily, confirm red, restore). That is the proof the hole is closed.

### Docs (living documents only)

Update paths in: `CLAUDE.md` (the `rbac.ts`, `role-templates.ts`, `notify.ts`, `notification-types.ts` mentions), `context/coding-standards.md`, `context/project-overview.md`, `context/prd-traceability.md`, `context/todos.md` (open items only), `context/features/31…42` (specs not yet built), and add the folder map plus the import-direction rule to `coding-standards.md`. Do **not** rewrite history: finished specs (01–30), the `History` section of `current-feature.md` and old `decisions-made.md` rows keep the paths that were true when written. Add one line in `decisions-made.md` ("Fix 05 moved these files; older entries use the old paths") so a reader is not misled.

### Out of scope

- Moving `tenant-scope`, `audit`, `errors`, `prisma`, `env`, `tokens`, `cookies`, `request-context` or `route-guard`.
- Splitting `modules/settings` or separating platform modules (separate decisions).
- Any behaviour, signature or export change. If a file needs editing beyond import paths, that is a sign the move is wrong for it.

## Notes

### Will this break anything?

- **Runtime behaviour:** no, if only paths change. `tsc` fails on any wrong static import, and the full unit + integration suites exercise every moved module.
- **Silently:** the two cases above — un-mocked `vi.mock` paths and the lint boundary. Both have explicit checks. Everything else a move can break is loud.
- **Open branches / merge conflicts:** any in-flight branch that touches a moved file conflicts on every import line. `main` is clean today; do this between specs.
- **Build output:** `dist/lib/` gains three subfolders; `node dist/index.js` must still boot (module resolution is relative, so this is a check, not a worry).

### Why not the alternatives

- **Leave it flat:** fine for now; the cost is growth. This fix is the cheap moment.
- **Move everything into folders (`infra/`, `auth/`, `audit/`, …):** the infrastructure files have 20–60 importers each; the churn dwarfs the benefit and makes the diff unreviewable.
- **Barrels per folder:** rejected above.
- **Merge `lib/notify` into `modules/notifications`:** `notify()` is called from other modules' transactions like `writeAudit`; it is a shared service, not a feature module. A separate decision if ever wanted.

## Testing

1. Before: record the file list of `src/lib/`, `npx tsc --noEmit` clean, the unit-test count, and the cycle check (`0 cycles`) — a small script over the relative-import graph (strongly-connected components) in the scratchpad is enough; write it again, do not commit it
2. After: `npx tsc --noEmit` is clean for `apps/api` and for `prisma/seed.ts`; `npm run lint` passes
3. `npm run test` passes with the **same test count** as before; `npm run test:integration` passes (every moved module is covered); run `test:integration:neon` only if the move touched `tenant-scope.ts` — it must not have
4. **`vi.mock` audit (one-off script, result recorded):** every string path passed to `vi.mock`, `vi.doMock`, `vi.importActual` or `import("…")` in `apps/api/src/**/*.test.ts` and `test-support/**` resolves to an existing file. Expected: zero unresolved
5. Lint boundary: the new `lint-boundaries.test.ts` cases pass, and fail against the old `eslint.config.mjs` (shown once, then restored)
6. Cycle check on the non-test graph: still **0 cycles**; the only `lib` → outside-`lib` import is still `notify → jobs/enqueue`; the only infrastructure → subfolder import is `audit → field-protection-registry`
7. `npm run build` passes; a fresh `dist/` boots (`/health` ok), `npm run worker` starts and ticks, `npm run db:seed` still runs
8. `git diff --stat -M` shows the moved files as **renames** with only import-line changes — no logic edits hidden in the move
9. Grep for the old paths in living docs returns nothing; the folder map is in `coding-standards.md`

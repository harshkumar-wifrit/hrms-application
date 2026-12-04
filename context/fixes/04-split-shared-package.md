# Fix — Split `packages/shared` into one file per domain

Branch: `fix/split-shared-package`

## Overview

`packages/shared/src/index.ts` is a single 1,293-line file with 212 exports covering every domain in the product (enums, module status, session, tenants, employees, org structure, settings, roles and permissions, audit, devices, jobs, notifications). Every spec appends to it, so every pair of branches that touch the contract conflict in the same file, and finding anything means scrolling. Specs 31–42 will add auth, MFA, policy, documents, approvals and import contracts — roughly doubling it.

This fix splits it into one file per domain behind the **same** barrel, so no importer changes (all 153 import sites use `@hrms/shared`). The split is mechanical; the one real hazard is how the new files import each other, because this package is consumed as raw TypeScript. That hazard was measured, and the requirements below are shaped around it.

**Depends on:** — (independent of 03 and 05)
**PRD:** none (repo hygiene)

## Problem

### Size and conflict surface

All of `apps/web` and `apps/api` import from the one barrel (154 `from "@hrms/shared"` statements, zero deep imports). The file is a flat mix of unrelated domains; `git log` shows nearly every spec touching it.

### The dependency graph is already clean

Analysed with the TypeScript AST on `main`. Cross-domain references form a DAG with no cycles, so the split needs no redesign:

| Domain | Uses from other domains |
|---|---|
| enums | — |
| module-status | enums |
| master-lists (departments/designations) | — |
| employees | — (but defines shared helpers `optionalText`, `optionalId`) |
| jobs, notifications | — |
| tenants | enums, module-status |
| org-structure | employees (`EmployeeRef`, `optionalText`) |
| devices | employees (`optionalText`) |
| audit | employees (`EmployeeAuditChange`), `calendarDate` |
| settings | enums, employees (`optionalText`, `optionalId`) |
| roles (permissions, role admin, access review) | settings (`reasonSchema`, `REASON_MAX_LENGTH`) |
| session | enums, roles (`PermissionKey`, `PermissionScope`) |

Four helpers are used across domains and today live in whichever section defined them first: `optionalText`, `optionalId`, `calendarDate` (private, not exported) and `reasonSchema` / `REASON_MAX_LENGTH` (exported, in the settings section). They move to a `common.ts` so that no domain imports a sibling only to borrow a helper — which would also have made `roles → settings → employees` a chain and `settings` a hidden hub.

### How the new files may import each other (measured — do not skip)

`@hrms/shared` has no build: `package.json` points `main`/`exports` at `./src/index.ts`. It is therefore loaded as **source** by five different tools, and today it works in all of them only because `index.ts` has no relative imports. A probe on a throwaway branch (2026-10-23; discarded) split out `enums.ts` and tried the three possible specifier styles:

| Specifier in `index.ts` | `tsc` (shared, api) | plain `node` (what `npm start` / `node dist/index.js` does) | `tsx` / Vitest | `next build` |
|---|---|---|---|---|
| `./enums` | **fails** (TS2459/TS2835) | **fails** (`ERR_MODULE_NOT_FOUND`) | works | — |
| `./enums.js` | passes | **fails** (`ERR_MODULE_NOT_FOUND`) | works | — |
| `./enums.ts` | **fails** until three tsconfig flags are set (TS5097), then passes | works | works | works |

`.js` is the usual TypeScript habit and the natural thing for a contributor to write — and it passes `tsc`, the unit tests and the dev server while **crashing the production API at boot**. The only style that works everywhere is **`./name.ts`** plus the compiler flags below. With them, the probe passed: `tsc` in all three workspaces, the API build, `node` loading the *built* `dist/`, `next build`, all 1,119 unit tests and `npm run lint`.

## Requirements

### New layout (`packages/shared/src/`)

Move declarations unchanged (no renames, no behaviour edits, no reordering of enum members). One file per row:

| File | Contents (current section) |
|---|---|
| `enums.ts` | `Role`, `ModuleCode`, `UserStatus`, `TenantStatus`, `SubStatus`, `EffectiveModuleStatus` |
| `module-status.ts` | `EXPIRING_WINDOW_DAYS`, `deriveModuleStatus`, `graceDaysLeft`, `isModuleUsable` |
| `common.ts` | `optionalText`, `optionalId`, `calendarDate`, `reasonSchema`, `REASON_MAX_LENGTH` |
| `session.ts` | `loginSchema`, `LoginInput`, `SessionUser`, `SessionTenant`, `Session` |
| `tenants.ts` | tenant lifecycle: create/update/toggle module schemas, `BillingBasis`, `Tenant*` types |
| `master-lists.ts` | `OrgKind`, `orgNameSchema`, `OrgItem`, `OrgListResponse` (departments & designations) |
| `employees.ts` | `EmployeeStatus`, list query, `employeeInputSchema`, employee/option/audit response types |
| `org-structure.ts` | `OrgUnitStatus/Kind`, legal entity / branch / cost centre schemas and types, `MONTH_NAMES` |
| `settings.ts` | `INVITABLE_ROLES`, `ROLE_LABELS`, `isValidTimeZone`, company, invite-user, user list types, `Subscription*` types |
| `roles.ts` | `PERMISSION_SCOPES`, `FIELD_GROUPS`, `PERMISSION_KEYS`, role matrix, assign/revoke/clone/status schemas, access review |
| `audit.ts` | `SETTINGS_AUDIT_*`, `AUDIT_SOURCES`, `AUDIT_EXPORT_MAX_ROWS`, audit query/response types |
| `devices.ts` | `DeviceStatus`, `DeviceHealth`, `deriveDeviceHealth`, `normalizeSerialNumber`, register/update schemas, list types |
| `jobs.ts` | `JobStatus`, job/worker health types, dead-job list |
| `notifications.ts` | categories, channels, inbox, preferences, delivery log, templates |
| `index.ts` | **barrel only** — `export * from "./x.ts"` lines, nothing else |

- The section comments and doc comments move with their declarations. A comment that cross-references another section (e.g. "see `reasonSchema`") must still be true.
- **Public surface must not change.** `common.ts` helpers that are private today (`optionalText`, `optionalId`, `calendarDate`) must **not** become public: the barrel re-exports `common.ts` by name (`export { reasonSchema, REASON_MAX_LENGTH } from "./common.ts"`), not with `export *`. Type-only re-exports use `export type` where the file is imported under `isolatedModules` (the web app) — `export *` is fine for whole-file barrels.
- Relative imports between shared files use the **`.ts` extension**, always (`import { Role } from "./enums.ts"`).
- No file in `packages/shared/src` may import from `apps/*`, Prisma or any Node/DOM API (existing rule: "`packages/shared` has no runtime dependencies on either app").

### Toolchain flags (required for the `.ts` specifiers)

- `packages/shared/tsconfig.json`: add `"allowImportingTsExtensions": true` (it already has `noEmit`).
- `apps/web/tsconfig.json`: add `"allowImportingTsExtensions": true` (it already has `noEmit`).
- `apps/api/tsconfig.json`: add `"rewriteRelativeImportExtensions": true` (the API emits, so `allowImportingTsExtensions` alone is not permitted; this flag allows `.ts` specifiers and rewrites them if a file is ever emitted. Shared sources are currently type-checked but not emitted into `dist/`; confirm that stays true).
- Do not add a build step to `packages/shared`, subpath `exports`, or path aliases. See *Why not the alternatives*.

### Guard against the `.js` trap

- Add `apps/api/src/shared-runtime.test.ts`: spawn **real Node** (not Vitest's resolver — that is what hides the problem) from the `apps/api` directory with `import('@hrms/shared')`, and assert it exits 0 and exposes a few known runtime exports (`Role`, `deriveModuleStatus`, `reasonSchema`). Failure message: shared files must import siblings as `./name.ts`; `.js` or extensionless breaks the production start. (Precedent: tests for `packages/shared` live in `apps/api` — decision 14 of spec 10; shared has no runner.)
- Prove it: change one specifier to `./enums.js`, confirm this test fails while `tsc` and the other tests still pass, revert. Record in the History line.

### Docs

- `context/coding-standards.md`: in the shared-package rules, add: files are split by domain, `index.ts` is a barrel, siblings import as `./name.ts`, the three tsconfig flags exist for that reason, and a new contract goes in its domain's file (or a new file + a barrel line), not at the end of `index.ts`.
- `README.md` structure block and `CLAUDE.md` mention of `packages/shared/src/index.ts` (if any) — keep accurate.
- `context/decisions-made.md`: a "Fix 04" section with the specifier table above (the reasoning is the valuable part) and the *Why not the alternatives* choices.

## Notes

### Will this break anything?

- **Import sites (153 files):** none change; they import the barrel, and the surface is held identical (see Testing 2).
- **Production API:** this is the one real risk, and it is the `.js`/extensionless specifier trap above. It is neutralised by using `./name.ts`, and the new test makes a regression fail in CI-equivalent (`npm run test`), not in production.
- **Web:** `transpilePackages: ["@hrms/shared"]` already makes Next compile the package source; `.ts` specifiers resolve (probe: `next build` passed). `apps/web` uses TypeScript 5.9 and the API uses 7.0.2; both accepted the flags in the probe.
- **`prisma/seed.ts`, `provision-roles.ts`, `tsx watch`:** run through `tsx`, which handles `.ts` specifiers (probe: OK).
- **Circular imports:** none in the analysed graph. Two cases to avoid when moving things: do not leave `reasonSchema` in `settings.ts` (it would force `roles → settings`), and do not have `enums.ts` import anything.
- **Merge conflicts:** any open branch that edited `packages/shared/src/index.ts` will conflict. Main is clean now; do this between specs, not while one is in flight.
- **Tree-shaking/bundle size:** `export *` barrels over ES modules are tree-shaken by Next; no change expected, but compare the web build's route sizes before and after rather than assume.

### Why not the alternatives

- **Keep one file, just add section dividers:** does not remove the conflict surface or the scroll.
- **Subpath exports (`@hrms/shared/notifications`) or a deep-import convention:** 153 import sites would change for no gain, and cross-domain imports between subpaths need package self-references that Vitest, Next and `tsc` resolve differently.
- **Give `packages/shared` a build step (`dist/`) so specifiers don't matter:** correct but a larger change — a build ordering problem for `dev`, Vercel and Railway, plus stale-output bugs. Not justified by a file split. Revisit if the package ever needs non-TypeScript consumers.
- **`.js` specifiers:** shown above to crash production.

### Out of scope

- Adding a test runner to `packages/shared` (decision 14 stands; tests stay in `apps/api`).
- Renaming or re-shaping any exported contract.
- The `Role` enum / `User.role` label question and anything in the PRD.

## Testing

1. Before: record `Object.keys(await import('@hrms/shared'))` (78 runtime exports at the time of writing) **sorted**, and the `tsc` export list (or declaration count) of the barrel
2. After: the sorted runtime export list is **identical** (a diff, not a count), and `optionalText`, `optionalId`, `calendarDate` are **not** exported
3. `npm run lint` (`tsc` in all three workspaces + ESLint) passes — a missing type export breaks a consumer here
4. `npm run test` passes with the same tests plus `shared-runtime.test.ts`; `npm run test:integration` passes
5. `npm run build` passes (includes `next build` and `tsc -p tsconfig.build.json`)
6. From a fresh API build: `node -e "import('./dist/app.js')"` (or `node dist/index.js`, `/health` ok) loads — the production path, not tsx
7. The `.js`-specifier negative test (Requirements → Guard) fails as described and is reverted
8. Run a cycle check over the relative imports in `packages/shared/src` (a throwaway script in the scratchpad, not committed): zero cycles
9. Compare the web build's route sizes before/after: no meaningful change
10. Browser walkthrough of three screens that lean on shared contracts — Settings → Roles, Core HR → Employees (edit sheet validation), Platform → Tenants (module status badges) — behave as before

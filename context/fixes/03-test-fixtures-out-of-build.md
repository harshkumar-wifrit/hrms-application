# Fix — Keep test fixtures out of the production build

Branch: `fix/test-fixtures-out-of-build`

## Overview

`npm run build --workspace=apps/api` compiles three test-only files into `dist/`, because they sit in `src/lib/` and the build config only excludes `*.test.ts` and `src/test-support/**`. They are never imported at runtime, so nothing misbehaves today, but a test-only module that registers state at import time is shipping in the artifact that Railway/Render runs, and the next fixture added to `lib/` will do the same.

This fix moves the fixtures into `src/test-support/` (already excluded from the build and already exempt from the test-only lint rules) and adds a test that fails if a test-only file ever re-enters the build.

**Depends on:** — (independent; do this one first, fix 05 builds on the new paths)
**PRD:** none (repo hygiene)

## Problem

Verified on `main` (2026-10-23): `tsc -p tsconfig.build.json --listFilesOnly` lists these under `src/`, and `dist/lib/` contains their `.js`:

| File | Lines | Imported by |
|---|---|---|
| `src/lib/prd-role-matrix.fixture.ts` | 184 | `role-templates.test.ts` (and named in a comment in `role-templates.ts`) |
| `src/lib/legacy-role-matrix.fixture.ts` | 97 | `role-templates.test.ts`, `integration/permissions.int.test.ts` |
| `src/lib/field-protection.fixtures.ts` | 35 | `audit.test.ts`, `field-protection.test.ts`, `log-redaction.test.ts`, `integration/audit-v2.int.test.ts` |

`field-protection.fixtures.ts` calls `registerProtectedFieldShape(...)` at module top level, i.e. importing it mutates the protected-field registry with a fake `SensitiveFixtureRecord`. Nothing in `src/` outside tests imports any of the three (checked), so the build is correct today only by accident.

## Requirements

### Move

- Create `apps/api/src/test-support/fixtures/` and `git mv` (history preserved) the three files into it. Keep the file names.
- Fix the relative imports **inside** the moved files: `./role-templates.js` → `../../lib/role-templates.js`, `./field-protection.js` → `../../lib/field-protection.js`. `@hrms/shared` is unchanged.
- Update the six importers listed above to the new path.
- `lib/role-templates.ts` line ~15 names `prd-role-matrix.fixture.ts` in a comment — update it to the new location. It is a comment only; do not add an import.
- `tsconfig.build.json` needs **no change** (`src/test-support/**` is already excluded). Do not add `*.fixture.ts` glob excludes — hiding a misplaced fixture is worse than failing on it (next section).

### Guard against regression

- Add `apps/api/src/build-contents.test.ts`: run the real TypeScript compiler (`tsc -p tsconfig.build.json --listFilesOnly`, from the `apps/api` directory) and assert that none of the files it lists under `src/` match `*.test.ts`, `*.int.test.ts`, `*.fixture.ts`, `*.fixtures.ts` or `/test-support/`. On failure the message names the offending file and says test-only code belongs in `src/test-support/`.
- Spawn the compiler in a way that works on Windows **and** Linux (resolve the `typescript` bin through Node rather than `npx`, which is `npx.cmd` on Windows). Measured cost is about 4 s; give the test a 30 s timeout.
- Prove the guard works: temporarily put a `x.fixture.ts` in `src/lib/`, confirm the test fails with the file named, remove it. Record this in the History line.

### Docs

- `context/coding-standards.md` (testing section): one line — fixtures and other test-only helpers live in `apps/api/src/test-support/` (`fixtures/` for data), never beside the code they test, because the build compiles everything in `src/` that is not excluded.
- `context/features/42-phase-1-gate.md` line ~14 mentions a `prd-matrix.fixture.ts` to be written: say it goes in `apps/api/src/test-support/fixtures/`.
- Older specs and `decisions-made.md` mention the fixtures by name only (no path) — leave them.

## Notes

### Will this break anything?

- **Runtime:** no. No production file imports a fixture (grep, plus a clean `tsc` build, prove it). `dist/` loses three files.
- **Tests:** the only way to break them is a wrong relative path, which `tsc --noEmit` (run by `npm run lint`) and the test run both catch immediately. No `vi.mock(...)` string refers to a fixture (checked).
- **Lint:** moved files fall under the existing `TESTS` glob (`src/test-support/**`) in `apps/api/eslint.config.mjs`, which only relaxes rules. Nothing to edit.
- **Vitest discovery:** fixtures are not `*.test.ts`, so they are not collected as tests, before or after.
- **Fix 05** moves `role-templates.ts` and `field-protection.ts` later; doing this fix first means 05 only has to update these three files' imports once.

### Out of scope

- Moving other helpers out of `lib/` (fix 05).
- Changing what the fixtures contain.

## Testing

1. Before the move: record the list of `src/` files `tsc -p tsconfig.build.json --listFilesOnly` reports (expect 140 incl. the 3 fixtures) and `dist` file count
2. After: the three fixtures are absent from `--listFilesOnly`; a build emits **three fewer** `.js` files and `dist/` has no `*fixture*` file
3. `npm run test` passes with the same number of tests **plus the new one**; `npm run test:integration` passes (`permissions` and `audit-v2` use the fixtures)
4. The new guard test fails when a `*.fixture.ts` is placed in `src/lib/`, and passes again once it is removed
5. `npm run lint` and `npm run build` pass for all workspaces
6. `node dist/index.js` still boots (health check at `/health` returns ok) from a fresh build

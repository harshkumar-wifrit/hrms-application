# Phase 1 reconciliation manifest

> **Status 2026-12-01 (final pass): reconciliation is complete.** A line-ending-insensitive comparison of `hrms-phase1-verification` with this repository found this repository to be a superset (it also holds the later FIN-2 fix, the Vitest launcher, the run lock and `docExpansion: "none"`). The one candidate file missing here, `.github/workflows/deploy.yml` (required by Spec 42 §4), was copied unchanged. The section-1 exclusions (`.env`, `.rej` files, patches, build output, local databases) were not carried over. Decision 42-14.

Prepared 2026-12-01. Compares the verification candidate `C:\Users\hkhar\OFFICE\hrms-phase1-verification` (a plain directory, no `.git`) against the base commit `f3b6f47` (Spec 39), extracted with `git archive` to a scratch directory. Build output, `node_modules`, local databases and the zip/tar files were excluded from the comparison.

**The original repository (`C:\Users\hkhar\OFFICE\hrms-application`) was not modified.** Its own uncommitted Spec 40 and Spec 41 worktree changes are separate from this candidate and are not part of this manifest except where noted.

Result of the comparison: 118 entries differ or exist on one side only (files and directories). The breakdown below is by origin. Attribution is by feature path and commit content, not by per-line diff history, so treat the grouping as a working map to check during reconciliation.

## 1. Must not be carried into the original (remove or exclude before any copy)

| Path | Why |
|---|---|
| `.env` | Local secrets for this verification database. Never commit. Gitignored in the original. |
| `apps/api/src/integration/rls.int.test.ts.rej`, `apps/api/src/modules/core-hr/employee-record-service.ts.rej`, `apps/api/src/modules/settings/record-registry.ts.rej`, `context/current-feature.md.rej` | Patch-reject leftovers. Each needs its hunk applied by hand or discarded after review. Not deliverables. |
| `apps/web/tsconfig.tsbuildinfo` | Build artifact. |
| `spec40.patch`, `spec41.patch` | Patch files used to build this candidate. Reference only. |
| `apps/api/.perf-results/`, `apps/api/.test-db*`, `apps/api/.dev-db` | Local output and databases (gitignored). |

## 2. Spec 40 origin (self-service and requests)

| Path | Change |
|---|---|
| `apps/api/src/modules/self-service/` (new) | Self-service requests module. |
| `apps/web/src/app/(dashboard)/requests/` (new), `apps/web/src/app/(dashboard)/ess/ess-requests-card.tsx` (new) | Requests UI. |
| `apps/web/src/app/(dashboard)/ess/page.tsx` | ESS page includes the requests card; link-button semantics fix (`nativeButton={false}`). |
| `packages/shared/src/self-service.ts` (new) | Shared types. |
| `prisma/migrations/20261124100000_self_service_profile_changes/` (new) | Migration. |
| `apps/web/src/components/shell/nav-list.tsx`, `apps/web/src/lib/nav-config.ts`, `apps/web/src/lib/nav-config.test.ts` | Navigation entries for requests. |
| `apps/web/src/components/status-badge.tsx`, `apps/web/src/lib/status.ts` | Status labels for request states. |

## 3. Spec 41 origin (bulk import and export)

| Path | Change |
|---|---|
| `apps/api/src/modules/core-hr/import-csv.ts`, `import-csv.test.ts` (new) | Bounded CSV parser. |
| `apps/api/src/modules/core-hr/import-service.ts` (new) | Import workflow: upload, validation, commit, failure, export, reconciliation. |
| `apps/api/src/modules/core-hr/import-commit-job.ts`, `import-commit-failure.ts`, `import-commit-failure.test.ts` (new) | Commit job and failure summary. |
| `apps/api/src/modules/core-hr/import-validation-job.ts` (new) | **Validation job (this pass).** |
| `apps/api/src/modules/core-hr/routes.ts`, `openapi.ts` | Import and export routes and OpenAPI entries. Preview route now answers 202 while validating. |
| `apps/api/src/jobs/handlers.ts` | Registers `core-hr.import.commit` and `core-hr.import.validate`. |
| `apps/api/src/jobs/queue.ts`, `registry.ts`, `runner.ts` | Generic `onDead` hook (dead-letter callback), needed by the import failure path. |
| `apps/api/src/modules/core-hr/employee-service.ts`, `employment-history-service.ts`, `employee-record-service.ts` | Shared extractions used by the import (creation in transaction, history transaction helper, statutory-ID import save). |
| `apps/web/src/app/(dashboard)/core-hr/import/` (new), `apps/web/src/app/(dashboard)/core-hr/employees/employee-export-button.tsx` (new) | Import page (job-backed status polling; stale-preview fix) and export button. |
| `apps/web/src/app/(dashboard)/core-hr/employees/employees-page.tsx`, `page.tsx` | Export button wiring. |
| `apps/web/src/lib/api-client.ts` | Download helper and CSV upload helper. |
| `apps/web/src/app/(dashboard)/core-hr/employees/[id]/record-sections.tsx` | Bank-account status labels for `rejected` and `withdrawn` (was a TypeScript failure in the Spec 41 build). |
| `prisma/migrations/20261127120000_bulk_import_export/`, `20261127140000_import_reconciliation/`, `20261201100000_import_commit_job/`, **`20261202100000_import_validation_job/` (this pass)** | Migrations. |
| `prisma/schema.prisma` | `ImportBatch`, `ImportRow`, status enum (incl. `committing`, `validating`). |
| `apps/api/src/integration/bulk-import-export.int.test.ts`, `phase1-acceptance.int.test.ts`, `audit-completeness.int.test.ts` | Import tests; upload helpers run the validation job. |
| `apps/api/src/integration/import-validation-job.int.test.ts` (new, this pass) | Validation job tests VAL-1 to VAL-4. |
| `apps/api/src/perf/import-capacity.perf.test.ts` (new, this pass) | 5,000-row capacity measurement. |

## 4. Spec 42 origin (acceptance, authorization, audit, performance, documentation)

| Path | Change |
|---|---|
| `apps/api/src/lib/access/prd-matrix-gate.test.ts` (new), `apps/api/src/test-support/fixtures/prd-matrix.fixture.ts` (new) | PRD authorization matrix gate: 18 PRD cells and 22 pinned interpretations. |
| `apps/api/src/integration/role-template-matrix.int.test.ts` (new) | Authorization route sweep, 125 cases. |
| `apps/api/src/test-support/audit-route-registry.ts` (new), `audit-route-registry.test.ts` (new), `apps/api/src/test-support/list-mutation-routes.ts` (new) | Audit ledger: 103 mutation routes, **97 audited, 6 exempt** (after the 2026-12-01 refresh-reuse fix, section 11). |
| `apps/api/src/integration/audit-completeness.int.test.ts` (new) | Audit completeness over HTTP. |
| `apps/api/src/integration/acceptance-criteria.int.test.ts` (new), `phase1-acceptance.int.test.ts` (new) | Acceptance criteria evidence. |
| `apps/api/src/perf/baseline.perf.test.ts`, `apps/api/vitest.perf.config.ts` (new) | Performance baseline harness. |
| `apps/api/src/lib/prisma.ts` | `DATABASE_POOL_MAX` opt-in (default unchanged at 10). Performance experiment. |
| `scripts/audit-deps.mjs`, `scripts/verify-traceability.mjs` | Dependency-audit and traceability scripts. |
| `.github/` (new) | CI workflow updates: traceability step, gitleaks step (pinned version, history scan). Not run remotely. |
| `context/perf-baseline.md`, `context/threat-model-phase1.md`, `context/phase-1-acceptance.md`, `context/phase-1-owner-decisions.md`, `context/spec-41-progress.md`, `context/spec-42-progress.md`, `context/prd-traceability.md`, `context/decisions-made.md`, `context/project-overview.md`, `context/coding-standards.md`, `context/current-feature.md`, `CLAUDE.md` | Documentation. |
| `apps/api/src/test-support/factories.ts`, `apps/api/src/test-support/route-cases.ts`, `apps/api/src/test-support/approvals.ts` | Test fixtures for the matrix and approvals. |

## 5. Shared integration fixes (used by more than one spec)

| Path | Change |
|---|---|
| `apps/api/src/app.ts` | Route mounting for the combined modules. |
| `apps/api/src/lib/tenant-scope.ts`, `tenant-scope.test.ts`, `apps/api/src/integration/tenant-scope.int.test.ts` | Tenant scope readers include the new models. |
| `apps/api/src/integration/rls.int.test.ts` | RLS table inventory includes the import models. **Has a `.rej` leftover; resolve by hand.** |
| `apps/api/src/integration/jobs.int.test.ts`, `notifications.int.test.ts` | Test isolation: a notifications run could dead-letter another file's jobs; import jobs parked in the test database. |
| `apps/api/src/test-support/global-setup.ts` | Parks email, commit and validation jobs in the test database. |
| `apps/api/src/test-support/jobs.ts` (new) | Runs one job by id for tests (commit and validation). |
| `apps/api/src/test-support/embedded-db.ts`, `embedded-db.test.ts` | Constrained `TEST_DB_DIR`; **the integration exit-code fix** (`npm run test:integration` returned 0 when tests failed; now exits 1 on failure). |
| `apps/api/vitest.config.ts` | Worker and pool settings. |
| `apps/api/src/lint-boundaries.test.ts` | Lint boundaries for the new modules. |
| `apps/api/src/openapi/build.ts`, `index.ts`, `registry.ts` | OpenAPI registry for the new routes; coverage test. |
| `apps/api/src/modules/approvals/*`, `apps/api/src/lib/approvals/registry.ts` | Approval outcome registry (spec 37 base) used by the requests module. |

## 6. Security fixes

| Change | Location |
|---|---|
| Production dependency audit: 1 critical + 2 moderate → 0 (`cross-spawn` 7.1.2, `fast-uri` 3.1.9, `ip-address` 10.7.7, `vite` 8.4.0, `vitest` 5.0.3, `concurrently` 9.2.5 with `shell-quote` 1.12.0). | `package.json`, `package-lock.json`, workspace package files |
| Import CSV formula-injection neutralization and PAN-free error output. | `import-csv.ts`, `import-commit-failure.ts`, `import-service.ts` |
| Audit actions for import upload, validation, commit, failure, export, cancellation. | `import-service.ts`, `import-validation-job.ts` |
| Export is directory fields only; protected sections are not selected. | `employee-service.ts` |

## 7. Test infrastructure fixes

- Integration exit code fixed (see section 5).
- Import commit and validation jobs parked in the test database; tests run their own batch's job (`test-support/jobs.ts`).
- Test-isolation fix: notifications' real-queue test could dead-letter jobs.
- `perf:baseline` and `perf` import-capacity harness added.

## 8. Dependency and lockfile changes

- `package.json` and `package-lock.json` changed (security overrides above). `pnpm-workspace.yaml` exists in the candidate and not in the base. **Confirm which package manager the original uses before copying the lockfile.**
- `apps/web/tsconfig.json`, `apps/web/next.config.ts`, `apps/web/package.json`, `packages/shared/package.json`: build configuration for the Turbopack root and API build.
- `apps/web/AGENTS.md`, `apps/web/next-env.d.ts`: generated by Next; review before copying.

## 9. Prisma and migrations

Migrations to apply in order after the base: `20261124100000_self_service_profile_changes`, `20261127120000_bulk_import_export`, `20261127140000_import_reconciliation`, `20261201100000_import_commit_job`, `20261202100000_import_validation_job`. Each is additive and was applied to fresh databases in the test runs. Do not run `db push`.

## 10. Reconciliation procedure (file-level, preserves the original's uncommitted work)

1. **Freeze.** Record the original's `git status` and `git diff --stat` in a dated file. Do not touch the original until this is done.
2. **Back up.** Copy the entire original working tree to a dated archive outside the repository (e.g. `hrms-application.backup-2026-12-01`). Confirm the copy by file count and checksums.
3. **Classify the original's own uncommitted changes** (Spec 40 and Spec 41 worktrees) against sections 2 and 3. Any file the original has modified **and** the candidate has modified must be merged by hand, hunk by hunk. Never overwrite it wholesale.
4. **Copy by section, not by directory**, in this order: section 5 (shared fixes), section 6 (security), section 8 (lockfile, only after the package manager question is answered), section 9 (migrations, with the migration folder names unchanged), then sections 3, 2 and 4. After each section run `npm ci`, `npm run lint`, and the unit suite.
5. **Exclude** everything in section 1.
6. **Resolve the four `.rej` files** by applying the hunks manually; do not copy `.rej` files.
7. **Verify.** Run the full integration suite serially (`npm run test:integration`) on a fresh embedded database; run `npm run build`; run `node scripts/verify-traceability.mjs`; run the gitleaks scan with the pinned version. Compare counts with `context/spec-42-progress.md`.
8. **Commit only when asked**, on a branch the owner chooses. Do not push, merge or delete branches from this procedure.

This procedure has **not** been executed. The original repository is unchanged. *(Superseded: see the status note at the top — the reconciliation is complete.)*

## 11. Technical closure fixes (2026-12-01) — added to the candidate, not reconciled

Not yet in the base comparison above; each file below must be added to the reconciliation by the same section rules.

| Path | Change | Section it belongs to |
|---|---|---|
| `apps/api/src/modules/auth/service.ts` | Refresh-token reuse writes `auth.refresh_reuse` in the same committed transaction as the family revocation (`revokeAfterReuse`), before the 401. Three reasons: `rotated_token_reused`, `concurrent_use`, `session_ended`. Normal rotation unchanged. | Section 6 (security) |
| `apps/api/src/modules/auth/service.refresh-reuse.test.ts` (new) | Unit tests for the branch logic and commit ordering (5 tests). | Section 4 |
| `apps/api/src/integration/sessions.int.test.ts` | Four real-Postgres tests for the reuse audit (rotated reuse, sign-out reuse, concurrent presentation, ordinary rotation writes no row). | Section 4 |
| `apps/api/src/lib/audit-actions.ts` | `auth.refresh_reuse` added to `AUTH_AUDIT_ACTIONS` and documented. | Section 5 |
| `apps/api/src/test-support/audit-route-registry.ts` | `POST /api/auth/refresh` moved from EXPLICITLY_EXEMPT to AUDITED. | Section 4 |
| `context/phase-1-owner-decisions.md`, `context/phase-1-reconciliation-manifest.md`, `context/spec-42-progress.md`, `context/threat-model-phase1.md` | Documentation of the above and of the owner decisions. | Section 4 (documentation) |

**Local database only (not a code change):** the verification dev database (`hrms_dev`, 127.0.0.1:54338) was behind by one migration; `20261202100000_import_validation_job` was applied with `prisma migrate deploy`. Its import preview could not reach `validated` before. Any other database that is behind needs the same deploy step.

**Test data created in the local dev database only:** one synthetic HR account (`synthetic-mfa-check@example.test`) with a TOTP factor, and imported synthetic employees `SYN-0001..0003` and the mobile-run rows. Do not copy these into any other environment.

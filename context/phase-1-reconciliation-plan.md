# Phase 1 reconciliation and acceptance preparation (2026-12-01)

Status of this document: PREPARATION ONLY. The original repository `C:\Users\hkhar\OFFICE\hrms-application` was not modified. Nothing was pushed, committed, merged, deployed or run against a remote. No tests were re-run (per the brief). Evidence below comes from read-only inspection, `git archive` of base `f3b6f47` into scratch, and a byte-level classifier (CRLF-only differences ignored).

Scratch artifacts: `classify.py`, `merge_check.py`, `base/` (git archive of f3b6f47) in the session scratchpad.

## 0. Corrections to the manifest and owner file (found while verifying)

| # | Claim in source docs | What the code shows | Consequence |
|---|---|---|---|
| C1 | Manifest §4: `scripts/audit-deps.mjs` | Does not exist. The file is `context/audit-deps.mjs`. CI does not call it: the CI audit step runs `npm audit --omit=dev --audit-level=high`. `scripts/` holds only `verify-traceability.mjs`. | Misplaced script. Move to `scripts/` only if it is used; otherwise remove after owner approval. Do not copy blindly. |
| C2 | Manifest §4: gitleaks step "pinned version" | `.github/workflows/ci.yml` uses `gitleaks/gitleaks-action@v2`, a floating tag, not a commit SHA. | Pin to a SHA before the external run, or record the accepted risk. |
| C3 | Manifest §8: "confirm which package manager" | `package.json` declares npm `workspaces`; CLAUDE.md commands are npm; no reference to `pnpm` in package.json, `.github` or any `apps/*/package.json`. `pnpm-workspace.yaml` is a stray file (untracked in the original too). | Answer: npm. Do not copy `pnpm-workspace.yaml`. Removing the original's copy needs owner approval. |
| C4 | Owner decision 3b: remove `approval:act` from finance_executive and let chains name finance approvers "the engine already enforces the assignee" | **Incorrect as written.** `apps/api/src/lib/approvals/engine.ts:536` rejects any decision with 403 unless `canReachEmployee(approval:act, requester)` holds (or a delegation applies). Inbox visibility also uses `approval:act` (`engine.ts:126, 701, 720`). Removing the grant would stop a finance approver deciding their own assigned step. | The least-privilege option needs an engine change (allow decision when `current.resolvedApproverUserId === actor.userId`, keep `approval:act` for the inbox and non-assigned cases). That is an approval-engine change and must be approved as such. |
| C5 | Owner decision 3a/3b: "change the template" as the fix | Templates are seeded once per tenant at creation (`apps/api/src/modules/tenants/service.ts:164`, `lib/access/role-seed.ts`). No re-sync of existing tenants from the template file was found. | Any grant change needs a data migration or an explicit per-tenant grant update, plus a test that an existing tenant changes. Editing `role-templates.ts` alone changes only new tenants. |
| C6 | Owner file decision 4: Neon run "Blocks acceptance? No" | CLAUDE.md: `test:integration:neon` must be run "before merging a spec that touches migrations, row-level security, tenant-scope.ts/transaction handling or the pooler." This candidate adds 4 migrations and changes tenant-scope. | Not optional for merge. The owner record should say the Neon run is a merge gate, not only an acceptance item. |
| C7 | Acceptance file §6 "Validation as a job: still synchronous" and "5,000-row commit timing not measured" | The candidate contains `import-validation-job.ts`, `import-validation-job.int.test.ts`, and `perf/import-capacity.perf.test.ts`. §4 of the same file says the commit is job-backed. | §6 looks stale. Reconcile against spec-42-progress before the final status. Not verified here. |
| C8 | Manifest §3: "Spec 41 is in the original's worktree" | The Spec 41 worktree (`.worktrees/spec41`, branch `feature/41-bulk-import-export`) is an **older, synchronous snapshot**: `commitImport` returns 200 inline, no `import-commit-job.ts`, no `import-validation-job.ts`. The candidate supersedes it. | Treat the worktree as superseded. Its only unique lines are the synchronous commit path (replaced by the 202/job flow) and one comment in `prisma/schema.prisma` ("Waiting for approval (spec 40 routes an employee's own bank change through it). Nothing writes it yet."). Check that comment during the schema merge. |

## 1. Original versus candidate versus base (classifier result)

Base `f3b6f47` (673 files). Counts exclude generated code, `node_modules`, DB dirs, archives, `.env`. CRLF-only differences are ignored (`chain-service.ts`, approval settings pages, `migration.sql` of `20261124090000_approval_configure_hr_admin`, `migration_lock.toml` differ by line endings only).

- **ORIG-ONLY: none.** The original has no uncommitted change that the candidate lacks. Overwriting the original's files from the candidate cannot lose original content, except in the 16 BOTH-DIFFER files below, which need a merge.
- **CAND-ONLY, existing files changed (35):** `.gitignore`, `CLAUDE.md`, `apps/api/package.json`, `apps/api/src/integration/{jobs,notifications,sessions}.int.test.ts`, `apps/api/src/jobs/{handlers,queue,registry,runner}.ts`, `apps/api/src/lib/{audit-actions,prisma}.ts`, `apps/api/src/lib/notify/notification-types.ts`, `apps/api/src/modules/auth/service.ts`, `apps/api/src/modules/core-hr/{employee-service,employment-history-service,openapi,routes}.ts`, `apps/api/src/openapi/build.ts`, `apps/api/src/test-support/{embedded-db(.test).ts,global-setup.ts}`, `apps/api/vitest.config.ts`, `apps/web/{AGENTS.md,next.config.ts,package.json,tsconfig.json}`, `apps/web/src/app/(dashboard)/core-hr/employees/{employees-page,page}.tsx`, `apps/web/src/lib/api-client.ts`, `context/{coding-standards,decisions-made,project-overview}.md`, `package-lock.json`, `package.json`, `packages/shared/package.json`.
- **CAND-ONLY, new files (38):** import module (`import-csv`, `import-service`, `import-commit-job`, `import-commit-failure`, `import-validation-job` and tests), `lib/access/prd-matrix-gate.test.ts`, `test-support/{audit-route-registry(.test).ts, list-mutation-routes.ts, jobs.ts, fixtures/prd-matrix.fixture.ts}`, `modules/auth/service.refresh-reuse.test.ts`, `perf/*`, `vitest.perf.config.ts`, import/role-matrix/acceptance integration tests, `employee-export-button.tsx`, `core-hr/import/*`, `context/{audit-deps.mjs (misplaced), perf-baseline, phase-1-*, threat-model-phase1, spec-41-progress}.md`, four migrations, `scripts/verify-traceability.mjs`.
- **Already identical in both** (no action): Spec 40 self-service module, `requests/`, `packages/shared/src/self-service.ts`, self-service migration, `context/execution/`, approval engine files that the original already has, `apps/api/src/app.ts`, `.github/` is NOT identical (see §3).

### BOTH-DIFFER: 16 files, real merges

Three-way `git merge-file` (base, original, candidate):

| File | Orig lines vs base | Cand lines vs base | Conflicts | Action |
|---|---|---|---|---|
| `apps/api/src/integration/rls.int.test.ts` | 1 | 4 | **1** | Take candidate. Original's line `"ProfileChange",` is present in candidate line 57; candidate adds ImportBatch/ImportRow. Candidate is a superset (verified by diff). |
| `apps/api/src/modules/settings/record-registry.ts` | 9 | 15 | **1** | Take candidate. Candidate = original + ImportBatch registration (verified by diff). |
| `apps/web/src/app/(dashboard)/ess/ess-requests-card.tsx` | 29 | 29 | **1 (add/add)** | Take candidate. Only difference: `nativeButton={false}` on the "All requests" Button (verified by diff). |
| `context/current-feature.md` | 7 | 7 | **1** | Take candidate (combined-candidate status). The original's text is "Spec 40 in progress". The rejected `.rej` hunk ("Spec 41 In Progress") is superseded and must not be applied. Owner to confirm the active-feature line. |
| `context/spec-42-progress.md` | 33 (new) | 138 (new) | **1 (add/add)** | Take candidate; archive the original's draft in the backup. |
| `apps/api/src/integration/tenant-scope.int.test.ts`, `lib/tenant-scope.test.ts`, `lib/tenant-scope.ts`, `openapi/registry.ts`, `test-support/factories.ts`, `test-support/route-cases.ts`, `context/prd-traceability.md`, `package.json` | small | larger | 0 | Use merge result; confirm by `git diff` that original's lines are present. |
| `apps/api/src/modules/core-hr/employee-record-service.ts` | 132 | 151 | 0 | Use merge result. Candidate adds `requireStatutoryImportWrite` and `saveStatutoryIdInTransaction` (the rejected `.rej` hunks, already applied). |
| `prisma/schema.prisma` | 49 | 124 | 0 | Use merge result, then `prisma validate` and a fresh-database migrate check (§5). Check the Spec 41 comment line noted in C8. |
| `CLAUDE.md`, `.gitignore`, `apps/api/package.json`, `apps/web/package.json`, `packages/shared/package.json`, `audit-actions.ts`, `auth/service.ts`, `sessions.int.test.ts` | — | 2–76 | (orig unchanged = base) | Copy candidate. |

Note: the three-way merge result is only textual. For the 11 files marked "superset" or "merge", run the full test set after copying (§6).

## 2. Files to exclude (never copy)

- `.env` (none in candidate; the original's `.env` stays in place, gitignored).
- All `.rej` files: `apps/api/src/integration/rls.int.test.ts.rej`, `apps/api/src/modules/core-hr/employee-record-service.ts.rej`, `apps/api/src/modules/settings/record-registry.ts.rej`, `context/current-feature.md.rej`. **Verified that every rejected hunk is already applied** in the candidate except the current-feature status hunk, which is superseded.
- `spec40.patch`, `spec41.patch`, `base.tar`, `apps/web/tsconfig.tsbuildinfo`.
- Test/dev databases: candidate `apps/api/.test-db-*` (9 directories), original `apps/api/.test-db-spec41-*` and `apps/api/.test-db.failed-migration-20261126/`, `.dev-db`, `.perf-results`.
- Original-only untracked archives: `apps/api/src/dev-support.zip`, `apps/web/src/app.zip`. Their purpose is unknown. Inspect before any decision; do not delete without owner approval.
- Generated: `apps/api/src/generated/` (gitignored; run `prisma generate` after the schema merge). `apps/web/next-env.d.ts` (Next-generated; regenerate).
- `node_modules/`, `.next/`, `dist/`, logs, browser profiles, local credentials.
- `.worktrees/spec41`: a registered git worktree. Leave it alone; the owner decides whether to remove it.
- `pnpm-workspace.yaml` (C3).

## 3. CI and config (differences to decide)

- `.github/workflows/ci.yml`: the candidate version replaces the original's untracked version. Candidate adds `concurrency`, `fetch-depth: 0`, the traceability step, `NEXT_PUBLIC_API_URL` for build, and an explicit `GITHUB_TOKEN` env for gitleaks.
- `.github/workflows/deploy.yml` (candidate only): `workflow_dispatch` only, echoes the deploy order, deploys nothing, reads no secrets. Acceptable as documentation. Confirm the owner wants it before merge.
- CI runs Node **22**; every local result was produced on Node **24.15.0** (perf baseline environment). `package.json` declares no `engines`. The external CI run is the first Node 22 evidence.
- CI integration job uses embedded Postgres, not Neon (owner decision 4).

## 4. Security and test fixes that must survive reconciliation

| Fix | Files | Tests |
|---|---|---|
| Refresh-token reuse writes `auth.refresh_reuse` in the same committed transaction as the family revocation, before the 401. Rotation and revocation unchanged. | `apps/api/src/modules/auth/service.ts` (~lines 106–123), `lib/audit-actions.ts` (registered line ~68), `test-support/audit-route-registry.ts` (`POST /api/auth/refresh` → AUDITED, line 37) | `modules/auth/service.refresh-reuse.test.ts` (5), `integration/sessions.int.test.ts` (4 new) |
| Import CSV formula-injection neutralisation; PAN-free error output | `modules/core-hr/import-csv.ts`, `import-commit-failure.ts`, `import-service.ts` | `import-csv.test.ts`, `import-commit-failure.test.ts`, `bulk-import-export.int.test.ts` |
| Export is directory fields only; protected sections not selected | `modules/core-hr/employee-service.ts` | `bulk-import-export.int.test.ts`, `audit-completeness.int.test.ts` |
| Production dependency fixes: cross-spawn 7.1.2, fast-uri 3.1.9, ip-address 10.7.7, vite 8.4.0, vitest 5.0.3, concurrently 9.2.5 (shell-quote 1.12.0) | `package.json`, `package-lock.json`, workspace package files | `npm audit --omit=dev` (0) |
| Integration exit code returns 1 on failure | `test-support/global-setup.ts`, `embedded-db.ts`, `embedded-db.test.ts` | `npm run test:integration` |
| Test isolation: notifications and jobs runs no longer dead-letter other files' jobs; import jobs parked in test DB; `test-support/jobs.ts` | `integration/jobs.int.test.ts`, `notifications.int.test.ts`, `global-setup.ts` | integration suite |
| Authorization matrix gate (18 PRD cells, 22 pinned keys) and 125-case route sweep | `lib/access/prd-matrix-gate.test.ts`, `test-support/fixtures/prd-matrix.fixture.ts`, `integration/role-template-matrix.int.test.ts` | the three above |
| Audit ledger: 103 mutation routes, 97 audited, 6 exempt | `test-support/audit-route-registry.ts(.test)`, `test-support/list-mutation-routes.ts`, `integration/audit-completeness.int.test.ts` | same |
| RLS inventory includes ProfileChange, ImportBatch, ImportRow | `integration/rls.int.test.ts` | rls suite |
| Record registry for ImportBatch (audit name lookup) | `modules/settings/record-registry.ts` | tenant-scope suite |
| Pool default unchanged at 10 (`DATABASE_POOL_MAX` opt-in only, `1..100`) | `apps/api/src/lib/prisma.ts` | `perf:baseline` (run 2×) |
| Nav/status for requests; `nativeButton={false}` fix | `components/shell/nav-list.tsx`, `lib/nav-config(.test).ts`, `lib/status.ts`, `components/status-badge.tsx`, `ess-requests-card.tsx` | `nav-config.test.ts`, browser walkthrough |
| Bank-account status labels for `rejected` and `withdrawn` (was a Spec 41 build failure) | `core-hr/employees/[id]/record-sections.tsx` | web unit tests, `npm run build` |

## 5. Prisma and migrations

Order (all additive, all new in the candidate, none edits an applied migration — verified by byte comparison):

1. `20261124100000_self_service_profile_changes` — already in the original.
2. `20261127120000_bulk_import_export`
3. `20261127140000_import_reconciliation`
4. `20261201100000_import_commit_job`
5. `20261202100000_import_validation_job`

Steps: copy schema and migrations; run `npm run db:provision-roles` only if needed; run `prisma validate`; on a **fresh** local embedded database run `npm run db:migrate` (migrate dev, never `db push`) and confirm no drift; run `npm run db:local -- reset` if the original dev DB is behind (the candidate DB was behind by one migration — `20261202100000` needed `migrate deploy`). The original's dev DB is the owner's to reset; do not reset without consent.

## 6. Owner decision record (final form)

Engineering recommendation first in each row. Nothing approved.

| # | Decision | Current implementation (verified) | PRD / risk | Recommended least-privilege choice | Files affected | Required tests | Blocks Phase 1 acceptance? |
|---|---|---|---|---|---|---|---|
| D1 | Retention for encrypted staging | Erased on commit (`import-service.ts:649`) and cancel (`:529`). Never erased: failed batches and batches left at `uploaded`/`validated`. Skipped rows of a **committed** batch also stay encrypted (needed for error CSV). No `failedAt` column exists. | Data minimisation (no retention period). **Gap in the owner file:** it covers abandoned and failed batches only, not skipped rows of committed batches. | Recommend 30 days from last state change for uploaded/validated/failed; and a separate period (e.g. 30 days after commit) for skipped-row staging of committed batches. Owner must pick both. | `prisma/schema.prisma` (new `failedAt` or `stagingExpiresAt`), new migration, `modules/core-hr/import-service.ts`, new job handler in `jobs/handlers.ts`, `schedule` row migration, `lib/audit-actions.ts` | Unit: expiry selection; int: purge per tenant, idempotent, no committed Employee touched, audit row per batch, cross-tenant isolation, failed batch shows "expired" | **Yes** |
| D2 | Refresh-token reuse audit | Implemented (see §4). | Audit completeness, AU-series. | Confirm the fix. If the owner refuses it, record written acceptance of the gap and keep the registry exemption explicit. | (as §4) | (as §4) + `audit-route-registry.test.ts` | **Yes** until confirmed in writing |
| D2b | Six other audit exemptions | logout, mfa/setup, policy preview, read-all, read one, approval chain preview. | Low. | Accept. | `audit-route-registry.ts` | `audit-route-registry.test.ts` | No |
| D3a | Auditor `employee:read-personal: all` | `lib/access/role-templates.ts` auditor template (~line 277); field groups masked. | Full DOB/address/education/emergency contacts of every employee to a read-only role. | Change to `masked` or `department`. **Before choosing:** confirm the personal-profile read path honours `masked` (`employee-record-service.ts:261` uses `reaches(... "employee:read-personal")`). Apply through a tenant data migration, because templates seed only at tenant creation (C5). | `role-templates.ts`, a data migration, `test-support/fixtures/prd-matrix.fixture.ts`, `employee-record-service.ts` (if the read path needs a masked branch) | `prd-matrix-gate.test.ts`, `role-template-matrix.int.test.ts` (auditor cases), a new int test that an auditor sees masked personal fields and an existing tenant gets the change | **Yes** |
| D3b | Finance Executive `approval:act: all` | `role-templates.ts:201` (inside the finance_executive block). Used for inbox visibility (`engine.ts:126, 701, 720`) and the decision guard (`engine.ts:536`). | Reach over every requester's approvals, although assignment is per step. | **Not** a template-only fix (C4). Option A: keep as an intended grant and record it. Option B: engine change so an assigned approver may decide their own step without role-wide reach, and inbox scoped to assigned steps; then remove the grant. Option B is an approval-engine change and needs its own approval. | `role-templates.ts`, `lib/approvals/engine.ts`, data migration (C5) | `lib/access/scope.test.ts` (approval:act cases), approval int tests, a new int test: a finance approver decides an assigned step with no role-wide reach | **Yes** (decide A or B) |
| D4 | Embedded Postgres vs Neon as CI evidence | CI: embedded; Neon not run. | CLAUDE.md requires a Neon run before merging migrations / RLS / tenant-scope changes (C6). | Keep embedded for every PR; require one green Neon run recorded in spec-42-progress before merging these migrations and before acceptance. | none | `npm run test:integration:neon` | No for acceptance if the single run is accepted; **yes as a merge gate** |
| D5 | Young dependency versions (cross-spawn, ip-address, vite, vitest, fast-uri, concurrently) | Production audit 0; dev-only moderate findings remain (typescript-eslint / minimatch, 7). | Supply chain. | Accept production fixes after the owner reviews the cross-spawn diff; track dev findings with a review date. | `package.json`, lockfile | `npm audit --omit=dev` | No (owner sign-off requested) |

Also not decided and not in the owner file: the `settings:manage` (org_admin not granted) and `field:medical:write` (hr_admin) notes — keep as "confirm intent", non-blocking.

## 7. Retention implementation plan (for after D1 is approved)

1. **Clock.** `ImportBatch` has `createdAt`, `validatedAt`, `committedAt`, `cancelledAt` but no failure timestamp. Add `failedAt` (or a single `stagingExpiresAt` set on every transition) in a new migration. Do not infer the failure time from `updatedAt` (none exists).
2. **Job.** Name it `core-hr.import.staging-purge` (matches `core-hr.import.commit` / `core-hr.import.validate`), not `import.staging-purge`. Register in `jobs/handlers.ts`. Payload Zod-validated, handler idempotent.
3. **Schedule.** Scheduled jobs are `JobSchedule` rows written by migrations (pattern in `prisma/migrations/20261103120000_approval_delegation_sla/`). Write one per-tenant daily schedule in the migration, in the tenant's timezone, following the existing daily-schedule pattern in `handlers.ts` (lines ~37, ~59).
4. **Selection.** Under tenant context (RLS applies): `ImportBatch` with status in {`uploaded`, `validated`, `failed`} and clock older than the period, plus committed batches whose skipped-row period has passed. Only `ImportRow` rows with `encryptedData IS NOT NULL`. Never touch `Employee`, `EmploymentEvent`, or `AuditLog`.
5. **Erase.** Set `encryptedData` to `Prisma.JsonNull` (the pattern at `import-service.ts:529` and `:649`). Keep the batch row, its counts and status. Set the batch's status to `expired` only if D1 approves a new status value; otherwise show "expired" from the timestamp.
6. **Audit.** One audit row per batch in the same transaction, action e.g. `core-hr.import.staging_purged`, diff holds batch id, row count, reason. Register the action in `lib/audit-actions.ts`. No values, no PAN.
7. **Idempotent.** Second run finds no `encryptedData IS NOT NULL` rows and writes nothing.
8. **Tests.** Unit: expiry selection, boundaries, no-op on committed Employee rows. Int: purge per tenant, cross-tenant isolation (another tenant's batch untouched), idempotency, audit row, failed batch UI shows expired, committed employees unchanged. Update `audit-completeness` and `audit-route-registry` only if a route is added (none planned).
9. **OpenAPI.** Only if a route is added; the job has none.

## 8. External verification instructions (do not run until authorized)

Prerequisites: owner approves a throwaway branch and push. Nothing here is executed by this preparation.

**A. GitHub Actions (`ci.yml`).**
1. Pin the gitleaks action to a commit SHA first (C2).
2. Push the reconciled branch to a non-default branch; open a PR; confirm the `quality` job then the `integration` job both run.
3. Confirm the runner uses Node 22 and that `npm ci` succeeds with the committed lockfile.
4. Record the run URL, commit SHA and job results in spec-42-progress.

**B. Three negative checks (each on a throwaway branch, reverted after).**
- Failing test: add `expect(true).toBe(false)` in one unit test; expect `quality` to fail at "Unit tests".
- High-severity dependency: add a known high-severity package version in a scratch branch only; expect "Production dependency audit" to fail. Use an advisory with a documented version; do not add real malware.
- Planted fake secret: add a clearly fake AWS-style key string (e.g. `AKIAIOSFODNN7EXAMPLE`, AWS's documented example) in a throwaway file; expect "Secret scan" to fail. Do not commit a real-looking secret.
Record each failing run URL, then revert.

**C. History-based Gitleaks scan.** The CI job uses `fetch-depth: 0`, which covers the pushed range. For a full-history scan:
```
gitleaks git --log-opts="--all" --redact --verbose --report-format json --report-path <scratch>/gitleaks-history.json <repo-path>
```
Use the same pinned version as CI; record the version and the commit count. A finding must be triaged before acceptance. (Local gitleaks was already run per the brief; this repeats it on full history.) Check whether the repository is organisation-owned: the gitleaks action may need a license secret for organisation repositories. Do not add a secret to CI without owner approval.

**D. Dedicated Neon test branch.** Owner creates a branch of the non-production project. Put these in `.env` (never committed): `DATABASE_URL_TEST` (branch owner), `DATABASE_URL_TEST_APP`, `DATABASE_URL_TEST_PLATFORM`, `TEST_DB_ALLOWED_HOST` (the branch host). Then:
```
npm run test:integration:neon
```
The runner refuses non-test databases. Record the time, pass/fail counts, and the branch host (not the credentials). Run before merging the 4 migrations and the tenant-scope change.

**E. Isolated Neon backup/restore rehearsal.** Use the dedicated test branch with synthetic data only, never the production project:
1. Owner creates a second, empty test branch `restore-rehearsal`.
2. From the test branch, dump: `pg_dump --format=custom --no-owner --no-privileges <test-branch-url> > <scratch>/rehearsal.dump` (scratch path, not the repo).
3. Restore into the empty branch: `pg_restore --no-owner --no-privileges --dbname <restore-branch-url> <scratch>/rehearsal.dump`.
4. Compare table row counts and `prisma migrate status` on both branches.
5. Delete the rehearsal dump and the restore branch after recording results. Record in phase-1-acceptance §6.

## 9. Performance (Task 6)

- Keep `DATABASE_POOL_MAX` unset (default 10). Pool 30 measured no clear change (`perf-baseline.md` pool-size experiment).
- Spec 42 §3 says "Phase 1 does not fail on a miss, it fails on not measuring", and "misses are logged with a plan". The baseline records the miss honestly (read p95 > 500 ms beyond ~50 sessions; 936 ms at 100, 1.8 s at 200; zero errors) and a 4-item plan (perf-baseline "Misses and remediation plan"). This is a documented miss, not an automatic Phase 1 failure.
- Required for acceptance: the owner accepts the remediation plan in writing, and the plan is kept in `perf-baseline.md`. Do not claim the read target is met at 100 sessions.

## 10. Phase 1 status checklist

| Area | State |
|---|---|
| Technical verification (unit, integration, build, lint, Prisma validate, prod deps 0) | Done, per brief. Not re-run here. |
| Locally verified functionality (import walkthrough 28/28, end-to-end import, role/scope checks) | Done locally (acceptance file §3, §5). Stale items in §6 (C7). |
| Approved business policies | **None approved.** |
| Pending owner decisions | D1 (retention, incl. committed skipped rows), D2 (confirm), D3a, D3b — blocking. D2b, D4 (merge gate), D5 — non-blocking as recorded. |
| External verification | GitHub Actions run, three negative checks, history gitleaks, Neon integration run, Neon restore rehearsal — **all pending**. |
| Original-repository reconciliation | **Not started.** Plan in §1–§2. Original unchanged. |
| Performance | Measured; miss documented with plan; acceptance depends on the owner accepting the plan. |
| Remaining risks | Node 22 in CI vs Node 24 locally; floating gitleaks tag; the `approval:act` engine coupling (C4); template-only changes do not reach existing tenants (C5); the `context/audit-deps.mjs` stray; `pnpm-workspace.yaml` stray; unknown zip archives in the original. |

**Phase 1 status: Partial.** Not accepted. Blockers: D1, D2 confirmation, D3a, D3b decisions; the reconciliation; the external verification items.

## 11. Safe reconciliation execution plan (run only after authorization)

1. **Freeze.** In the original: `git status --porcelain > <scratch>/orig-status-2026-12-01.txt` and `git diff --stat > <scratch>/orig-diffstat.txt`. Record the spec41 worktree status too. No writes to the repo.
2. **Back up.** Copy the entire original working tree (excluding `node_modules`, `.next`, DB directories, and `.worktrees` only if separately backed up) to `C:\Users\hkhar\OFFICE\hrms-application.backup-2026-12-01`, outside the repo. Verify file count and SHA-256 for every file.
3. **Copy by section** (manifest §10 order), using the classifier list in §1 as the authoritative copy set:
   a. BOTH-DIFFER 16 files: take the merge result (§1 table). Diff each against the candidate; manually confirm the 5 conflicting files.
   b. Shared fixes (manifest §5), security fixes (§4 here), lockfile + package manifests (`package.json`, `package-lock.json`, workspace package.json), migrations (§5 order, names unchanged), then import/self-service/doc files.
   c. Exclude everything in §2.
   d. Preserve line endings: check `git config core.autocrlf` and `.gitattributes` first; then `git diff --stat` must match the expected counts, not whole-file churn.
4. **After each block:** `npm ci`, `npm run lint`, `npm run test`. Run `prisma validate` and `npm run db:migrate` on a fresh local DB after the schema block.
5. **Verify.** `npm run test:integration` serially on a fresh embedded DB; `npm run build`; `node scripts/verify-traceability.mjs`; gitleaks as in §8C. Compare counts with spec-42-progress.
6. **Commit only when asked**, on a branch the owner chooses. No push, merge, branch deletion, worktree removal or database reset without explicit approval.

## 12. Open questions for the owner

1. D1: the retention period(s), including skipped rows of committed batches (not in the current owner file).
2. D2: confirm the refresh-reuse audit fix.
3. D3a: confirm the auditor personal-data reach and that masking is the intended behavior.
4. D3b: choose Option A (keep, record) or Option B (engine change, then remove).
5. Which spec is the active feature after reconciliation (`current-feature.md`).
6. Keep or remove `pnpm-workspace.yaml`, `context/audit-deps.mjs`, and the two zip archives in the original.
7. Keep the `deploy.yml` documentation-only workflow?

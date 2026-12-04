# Spec 42 local gate progress

Status: **Phase 1 locally verified; formal acceptance pending — Phase 1 is NOT accepted.** Last updated 2026-12-03 (see "Acceptance verification report (3 December 2026)" at the end for the current state — 59 criteria: 38 PASS · 0 FAIL · 15 PENDING APPROVAL · 4 NOT VERIFIED · 2 NOT APPLICABLE; earlier sections are history). Every gate item that can be proven on this machine has evidence below; the items still open need GitHub, Neon, an owner decision, or further engineering (listed at the end).

Candidate: `C:\Users\hkhar\OFFICE\hrms-phase1-verification` — an ordinary directory (no `.git`) combining base commit `f3b6f47` (Spec 39) with the uncommitted Spec 40 and Spec 41 worktrees, plus the Spec 42 work below. No branch, worktree, commit, push, remote operation or deployment was made; the original repository and its worktrees were not modified.

## Gate criteria (PRD §18 Phase 1 + Spec 42)

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Employees imported with employment history | **Met (local)** | `phase1-acceptance.int.test.ts`: 300 employees, 2 entities, 3 branches, 14 planted bad rows, 44 history rows, reconciliation, as-of query, scoped role assignment, policy publish, audit and PAN-redaction checks — 8/8; re-passed on the job-backed commit. `context/phase-1-acceptance.md` |
| 2 | PRD authorization matrix enforced by tests | **Met (local)** | `prd-matrix-gate.test.ts` (13 templates × all 40 permission keys: 18 PRD §7 rows + 22 pinned interpretations; SoD); negative run: `manager approval:act` team→all in `role-templates.ts` failed naming it, restored byte-identical. `role-template-matrix.int.test.ts` 125/125 (every tenant route × 13 templates). Field level: `employee-record.int.test.ts`, field-protection tests |
| 3 | Sensitive actions covered by verified audit logging | **Met (local)** | `audit-route-registry.test.ts` 5/5 — 103 mutation routes: 96 AUDITED (service writes the action and names the record type; cited test asserts the action), 7 EXPLICITLY_EXEMPT with reasons; negative runs: a real unregistered route (`POST /api/self-service/zz-unaudited-probe`) and the env probe both failed naming the route. `audit-completeness.int.test.ts` 23/23 drives the 34 previously unevidenced routes over HTTP and checks actor, tenant, record, time window and bank/statutory redaction |
| 4 | Performance baseline recorded | **Met, with misses + plan** | `context/perf-baseline.md`: two comparable runs. Read p95 161–167 ms, write p95 ≤ 224 ms, landing-page API p95 41–43 ms; RLS +0.8–1.0 ms; role resolution +3.6–3.8 ms; 0 errors. Miss: read p95 858–936 ms at 100 simultaneous sessions, 1.8 s at 200 (20 % of design load) — remediation plan recorded. Browser paint unmeasured |
| 5 | CI and security checks verified | **Partial** | Locally verified: install (`npm install`, lockfile updated), lint, unit, integration, build, traceability, production audit (0 vulnerabilities). `.github/workflows/ci.yml` updated (traceability step, gitleaks history + token) and `deploy.yml` (documentation only). **Not done:** no GitHub run; the three negative pipeline checks (failing test, vulnerable dependency, planted secret); gitleaks not installed locally (stand-in pattern scan found only intentional test fixtures) |
| 6 | Threat model and documentation reconciliation | **Met (local), review pending** | `context/threat-model-phase1.md`; `project-overview.md` §2/3/4/5/9/10/11 and `coding-standards.md` reconciled; `CLAUDE.md` status and versions; `prd-traceability.md` reconciled and verified by `scripts/verify-traceability.mjs` (negative run proven). `security-review` skill pass not possible without a git diff |
| 7 | Applicable Phase 1 acceptance criteria | **Mostly met** | AC-03, AC-06, AC-08 Done; AC-01, AC-02 Partial only for salary (payroll, Phase 2); AC-04 Partial (on-leave routing is spec 63, Phase 2); AC-05/07/09/10 n/a until Phase 2/3 (todo tests). **Open:** backup/restore rehearsal of the Neon branch |
| 8 | Outstanding mandatory Spec 39–41 criteria | **Partial** | Spec 41: job-backed commit, retries, terminal `failed`, NT-24 to the uploader — done and tested. Browser acceptance for 39–41 done (28/28 + end-to-end import). **Open:** validation still synchronous (spec names a validation job), retention duration for abandoned/failed staging (owner decision), 5,000-row commit timing, two cosmetic import UI defects |

## Work done on 2026-12-01

- **Audit coverage:** full ledger (`audit-route-registry.ts`), mechanical evidence checks, `audit-completeness.int.test.ts`. The previous 19-entry ledger cited tests that did not assert several actions (import, bank update, chain draft/rollback, document confirm); corrected.
- **Authorization:** `PRD_PHASE1_PINNED` (every permission key accounted for), `role-template-matrix.int.test.ts`, real-file negative run.
- **Acceptance criteria:** `acceptance-criteria.int.test.ts` — AC-06 (email provider down → role assignment succeeds, email queued with retry, sent after recovery) plus named todos for AC-05/07/09/10.
- **Dependencies:** production audit 1 critical + 2 moderate → 0 (see decisions 42-8). The earlier "12 high + 1 critical" figure did not reproduce: the high findings had already been cleared by overrides before this session.
- **CI defect fixed:** `npm run test:integration` exited 0 when tests failed (embedded-postgres exit hook). Verified failing → 1, passing → 0. Same bug exists in the original repository.
- **Test-isolation defect fixed:** notifications' real-queue test could dead-letter `jobs.int.test.ts`'s jobs; runner `types` option + test.
- **Spec 41 blockers:** job-backed commit, `committing`/`failed`, generic `onDead` hook, NT-24, polling UI, `?batch=` link, migration `20261201100000_import_commit_job`.
- **Accessibility fix (Spec 40):** `/ess` "All requests" link-button lost native semantics (Base UI warning) — `nativeButton={false}`.
- **Performance:** `npm run perf:baseline --workspace=apps/api` (repeatable), two runs recorded.
- **Docs:** threat model, perf baseline, acceptance evidence, decisions 42-1…42-11, traceability (35 Done · 18 Partial · 172 Not started), project-overview, coding-standards, CLAUDE.md.

## Final regression (2026-12-01, latest candidate)

| Check | Result |
|---|---|
| Unit — API | 87 files, **1,325 passed** |
| Unit — web | 13 files, **131 passed** |
| Integration — full suite, fresh embedded Postgres (`.test-db-final`, port 54346) | **29 files, 1,272 passed, 35 todo, exit 0** (157 s) |
| — earlier full runs the same day | run 1: Windows native worker crash (`0xC0000409`) in `isolation.int.test.ts` (file passed 374/374 alone); run 2: AU-14 197/200 (cross-file queue race, fixed) |
| Authorization matrix | `prd-matrix-gate.test.ts` 4/4; `role-template-matrix.int.test.ts` 125/125 (in the full run) |
| Audit completeness | `audit-route-registry.test.ts` 5/5; `audit-completeness.int.test.ts` 23/23 |
| Import / export | `bulk-import-export.int.test.ts`, `phase1-acceptance.int.test.ts` (in the full run) |
| Sensitive fields | `employee-record.int.test.ts`, field-protection unit tests (in the runs above) |
| OpenAPI | `openapi.test.ts`, `docs-router.test.ts` (in the unit run) |
| Prisma | `prisma validate` OK; migrations applied cleanly to fresh databases |
| Lint | `npm run lint` exit 0 |
| Build | `npm run build` exit 0 (Next.js 16.4.6 + API tsc) |
| Dependency audit | `npm audit --omit=dev`: **0 vulnerabilities**; full tree 7 moderate (dev: typescript-eslint/minimatch) |
| Secret scan | **gitleaks not run** (not installed); stand-in regex scan: only intentional test fixtures |
| Traceability | `node scripts/verify-traceability.mjs` OK |
| `git diff --check` | n/a (not a git repository); equivalent check on the 51 files changed today: no conflict markers, trailing whitespace fixed in one file |
| Browser | 28/28 walkthrough checks + end-to-end import flow (`context/phase-1-acceptance.md` §5) |

## Work done in the final pass (2026-12-01, later)

| Item | Result | Evidence |
|---|---|---|
| Validation as a job (Spec 41) | **Done (local).** Upload stages and enqueues `core-hr.import.validate` in one transaction (status `validating`); preview answers 202 while pending; failure after retries ends `failed` and notifies the uploader (NT-24); validation audited (`employee.import.validate`); migration `20261202100000_import_validation_job`. | `import-validation-job.int.test.ts` VAL-1…4 (4/4); bulk-import, phase-1 and audit-completeness suites re-passed serially (44/44 with the new file) |
| Stale import preview (two UI defects) | **Fixed in code; not browser-verified.** The preview card stayed after commit, showing "validated" and repeating a skipped row's message. It is now hidden once results exist, and the header shows the live status. | Code review only; a browser check is still needed |
| 5,000-row import capacity | **Measured.** Commit transaction 121 s (all-or-nothing) and 188 s (partial), against an 8 min limit. Validation about 1 s. Counts, duplicates, history and audit all reconciled. | `context/perf-baseline.md` § Import capacity; `apps/api/src/perf/import-capacity.perf.test.ts` |
| Concurrency: pool-size experiment | **Not a fix.** Pool 30 vs default 10: read p95 at 100 sessions 905 vs 1,002 ms; at 200 sessions 1,853 vs 2,112 ms; at 25 sessions and at baseline load it was worse. One run each, shared machine. Default kept at 10; `DATABASE_POOL_MAX` is opt-in. Target (<500 ms at 100 sessions) still missed. | `context/perf-baseline.md` § Pool-size experiment |
| Gitleaks (pinned 8.30.1, local) | Candidate scan (excluding `.env` and build cache): **4 findings, all intentional** — 3 test fixtures and a banned-password list in `packages/shared/src/auth.ts`. No real secret found. | Scan output in scratchpad |
| CI negative checks (local, isolated fixtures) | **Verified locally:** planted fake token detected (exit 1); deliberately failing test exits 1; vulnerable lodash 4.17.15 reported by `npm audit` (real advisories). Remote CI run still pending. | Scratchpad fixtures |
| Full integration suite (serial, embedded PG 18) | **30 files, 1,276 passed, 35 todo, exit 0** (1,272 before, plus 4 new). | `integration-full.log` |
| API unit suite after last change | **87 files, 1,325 passed.** Web unit suite unchanged at 131 (not re-run after the final API-only edits). | — |
| API lint / type-check | Lint exit 0 on changed areas; `tsc --noEmit` exit 0 for API and web. | — |
| Owner decision table | Written: `context/phase-1-owner-decisions.md`. | — |
| Reconciliation manifest | Written: `context/phase-1-reconciliation-manifest.md` (118 differing entries; the four `.rej` files and `.env` are excluded). Procedure **not executed**. | — |

## Technical closure pass (2026-12-01, latest)

Status separation — each row says what kind of evidence it has.

| Area | State | Evidence |
|---|---|---|
| **Technical implementation completed** | Refresh-token reuse now writes `auth.refresh_reuse` in the same committed transaction as the family revocation, before the 401. Three reasons: `rotated_token_reused`, `concurrent_use`, `session_ended`. Normal rotation writes no row. No raw token or hash in the row. Audit ledger: 97 audited, 6 exempt. | `modules/auth/service.ts` (`revokeAfterReuse`); `lib/audit-actions.ts`; `test-support/audit-route-registry.ts` |
| **Automated tests passed** | API unit **88 files, 1,330 passed** (was 1,325; +5 refresh-reuse unit tests). Web unit **13 files, 131 passed**. Integration full serial run **30 files: 1,279 passed, 35 todo, 1 failed** before the AU-14 fix (superseded by the final pass below). Auth integration (`sessions`, `auth-hardening`, `mfa`) and audit completeness inside that run. Prisma validate OK. Traceability OK (225 rows, 35 Done, 18 Partial, 172 Not started). `npm audit --omit=dev`: 0 vulnerabilities. Production build exit 0 (needs `NEXT_PUBLIC_API_URL` in the build environment, see manifest). Lint exit 0 after fixing a type error in `perf/import-capacity.perf.test.ts`. | `api-unit.log`, `web-unit.log`, `integration-full.log`, `audit-prod.log`, `build.log`, `lint2.log` in the scratchpad |
| **Integration failure, fixed** | `jobs.int.test.ts` › AU-14 "lists dead jobs … never the payload": expected total 2, got 3 in the full run. The platform dead-letter list is global, so another file's dead job in the same database leaks in. **The file passes alone, 40/40.** Cross-file test-isolation defect, not a product defect. Fixed in the final pass below (test-only change). | `jobs.int.test.ts:605-617` |
| **Browser acceptance passed** | Executed in Microsoft Edge (Playwright, 1366 px and 390 px) against `http://localhost:3200` and API `:4200`, on the isolated `hrms_dev` database: MFA step after password; correct TOTP completes sign-in; import upload → background validation → preview → commit; no stale "validating"/"importing" text after results; a duplicate-message check on an invalid file (one message); all-or-nothing blocks commit while rows are invalid; no horizontal overflow on login, MFA step, import page and results at 390 px; keyboard-only MFA sign-in and keyboard-only upload/commit at 390 px. **11/11 desktop checks + 6/6 mobile/keyboard checks.** Console errors: 0. | `scratchpad/browser-results.json`, `browser-results-mobile.json`, `shots/` |
| **Browser limits** | Not verified: screen-reader behaviour, focus-ring contrast, and the full keyboard path through every page. Desktop was checked at 1366 px only. | — |
| **Owner decisions pending** | Staging retention (**blocks**); confirm the refresh-reuse fix (**blocks until confirmed or accepted in writing**); auditor `employee:read-personal: all` and finance `approval:act: all` (**blocks**). Each now has verified current behaviour and a least-privilege option in `phase-1-owner-decisions.md`. Nothing approved. | `context/phase-1-owner-decisions.md` |
| **External verification pending** | GitHub Actions has not run. Gitleaks 8.30.1 re-run locally after an official, checksum-verified install (see the final pass); a history scan still needs git history, which exists only in CI. Neon backup/restore rehearsal not done. Neon integration run not done. | Owner instructions below |
| **Performance risks** | Default pool stays at 10 (`DATABASE_POOL_MAX` opt-in). Read p95 at 100 sessions still misses the 500 ms target (~1.0 s). Next step: isolate the load generator from the database host and re-measure. Not re-measured in this pass. | `context/perf-baseline.md` |
| **Original-project reconciliation** | Pending and **not executed**. Manifest updated with section 11 (this pass's changes). The original repository and its Spec 40 / 41 worktrees were not touched. | `context/phase-1-reconciliation-manifest.md` |
| **Phase 1 accepted?** | **No.** Mandatory criteria are not satisfied: owner decisions pending, remote CI not run, Neon rehearsal not run, and the perf target missed. AU-14 is fixed. | — |

## Final verification pass (2026-12-01): AU-14 fix and regression

**AU-14 root cause.** `jobs.int.test.ts` › "lists dead jobs ... never the payload" asserted `total === 2`. The platform dead-letter list (`GET /api/jobs/dead`) is global and counts every dead job in the database. `import-validation-job.int.test.ts` (VAL-3) leaves a dead `core-hr.import.validate` job, and the `afterEach` in `jobs.int.test.ts` removes only `itest.*` jobs, so that job survived into the run when the other file ran first. The product list behaves correctly; the test assumed an empty dead-letter table.

**Fix (test file only; no production change).** `apps/api/src/integration/jobs.int.test.ts`:
- Still asserts this test's own jobs by id and their properties (type, attempts, last error, tenant name; the platform job has a null tenant, no payload).
- New: the test's queued job is absent from the list, by id.
- `total === 2` replaced by a bracket: `total` must be at least the database's dead count read just before the request and at most the count read just after. The total must still count dead jobs only, nothing is hardcoded, and no other test's jobs are deleted.

| Area | Result | Evidence |
|---|---|---|
| Focused: `jobs.int.test.ts` | **40/40 passed** after the fix | Vitest run in the candidate |
| Full serial integration suite, fresh embedded PostgreSQL 18 (truncated by the global setup each run; `--no-file-parallelism`) | **Run A:** 30 files, 1,280 passed, 35 todo, 0 failed, exit 0 (266 s). **Run B** (exit code read directly from vitest): 30 files, 1,280 passed, 35 todo, 0 failed, **exit 0** (277 s). 1,315 tests in total. | `integration-full.log`, `integration-full-2.log` |
| Failing-exit check | A deliberately failing probe file (`expect(1).toBe(2)`) run through the same runner exited **1**. The probe was deleted afterwards. | `exit-probe.log` |
| API unit suite | 88 files, **1,330 passed** | `npm run test --workspace=apps/api` |
| Web unit suite | 13 files, **131 passed** | `npm run test --workspace=apps/web` |
| Prisma validation | Schema valid | `npx prisma validate` |
| Workspace lint (API `tsc --noEmit` + ESLint, web ESLint, shared) | **Exit 0** | `lint.log` |
| Traceability | 225 rows: 35 Done, 18 Partial, 172 Not started. Every Done row cites an existing test file naming its ID. | `scripts/verify-traceability.mjs`, exit 0 |
| Production dependency audit (`npm audit --omit=dev`) | **0 vulnerabilities** | `audit.log` |
| Production build | **Exit 0.** Run with `NEXT_PUBLIC_API_URL=http://localhost:4200` set for the build process only. Without it the build fails in `apps/web/src/lib/env.ts`, because Next.js does not read the root `.env`. This is a build-environment requirement, not a code defect. | `build2.log` |
| Gitleaks 8.30.1 | **Installed and scanned.** Downloaded the official release archive and checksums file from the GitHub release; SHA-256 of `gitleaks_8.30.1_windows_x64.zip` matched `d29144de...afc4e`; `gitleaks version` reports 8.30.1. Scan of a copy of the candidate source tree (excluded: `node_modules`, `dist`, build and test database directories, `*.zip`; no allowlist, default rules): **8 findings, none a real secret.** 4 are in the local `.env` (gitignored, not in any commit; values not printed). 3 are intentional test fixtures (`apps/api/src/lib/mfa/secret-store.test.ts:16`, `apps/api/src/lib/mfa/totp.test.ts:8`, `apps/api/src/integration/auth-hardening.int.test.ts:133`). 1 is a breached/common-password denylist entry (`packages/shared/src/auth.ts:59`). No broad exclusion was added. | `gitleaks-phase1-final.json` |
| Gitleaks limits | Directory scan only. No git history exists in the candidate, so the commit-history scan CI performs has not run. The two `.zip` archives are untracked files in the original worktree, not part of the candidate, and were not scanned. | — |

**Phase 1 acceptance: still NO.** The AU-14 defect is closed and the local regression is green. Open: the four owner decisions (unchanged, see `context/phase-1-owner-decisions.md`), remote GitHub CI (including its negative checks and history secret scan), the Neon backup/restore rehearsal and the Neon integration run, the 500 ms read target at 100 sessions, and original-repository reconciliation (not executed).

### Local environment notes (this pass)

- The verification dev database was one migration behind. `20261202100000_import_validation_job` was applied with `prisma migrate deploy` (local `hrms_dev` only). Without it the import preview never reached `validated`.
- Web dev and build need `NEXT_PUBLIC_API_URL` in their own environment. The root `.env` is not read by `apps/web`.
- Test data created in the local dev database only: a synthetic HR account `synthetic-mfa-check@example.test` with a TOTP factor, and synthetic employees `SYN-0001..0003` and `SYN-0201..0202`. Delete them before any other use of this database.
- The login rate limiter (5 attempts per email per window) blocked repeated browser runs; it behaved correctly and returned 429 with `Retry-After`.

### Owner verification instructions (external gates; safe, no production access)

1. **GitHub Actions:** on a branch the owner chooses, push and run `ci.yml`. Prove the three negative checks remotely: a deliberately failing test, a vulnerable dependency, and a planted fake token. Record the run URL here. Do not merge from this procedure.
2. **Gitleaks:** the local install, checksum and directory scan are done (final pass). Still open: a history scan of the candidate, which needs its git history (CI or the owner's repository).
3. **Neon backup/restore rehearsal:** on the dedicated Neon branch only: take a branch snapshot, restore it to a new branch, run `npm run db:migrate:deploy` against the restored branch with the owner URL, run `npm run test:integration:neon`, then delete the restored branch. Record timings and results. Never point these at production.
4. **Neon integration run:** `npm run test:integration:neon` against the test branch, recorded as the Phase 1 CI evidence.

## Remaining blockers before Phase 1 can be accepted

1. **Remote CI:** commit the candidate on a branch (owner's call), run `ci.yml` on GitHub, and prove the three negative checks remotely. Local verification is recorded separately above.
2. **Backup / restore rehearsal** of the Neon branch (PRD gate "restore rehearsed"); AU-16 weekly verification listed as ops.
3. **Owner decisions (see `context/phase-1-owner-decisions.md`):** staging retention duration (**blocks**); refresh-token reuse audit (**blocks**, or written acceptance of the gap); auditor `employee:read-personal` and finance-executive `approval:act` reach (**blocks**); the other audit exemptions, pinned grants, Neon-as-evidence and dependency sign-off (not blocking if accepted).
4. **Performance:** the 500 ms read target at 100 sessions is still missed. The pool size is not the fix. Next: separate the load generator from the database host and re-measure; reduce transactions per request. Browser first-content time is unmeasured.
5. **Import commit performance:** 188 s of an 8 min limit on this machine is sufficient but not a wide margin; batching per-row lookups is the next optimisation if production hardware is slower.
6. **Browser verification** of the import page fixes (stale preview, validating state) and the MFA-enabled sign-in path is not yet done.
7. **Spec 40/41 decisions** are not yet in `decisions-made.md` sections of their own (only their progress files).

Phase 2 must not start until these are closed or explicitly deferred by the owner.

## Owner-directed pass (1 December 2026): retention, Auditor, Finance Executive

Scope: the verification candidate only. The original repository, its branches and its worktrees were not modified. Nothing was committed, pushed, deployed or reconciled.

- **Retention (D1) implemented.** New `ImportBatch.stateChangedAt`, set at every status transition and backfilled from the existing timestamps (migration `20261203100000_import_staging_retention`). Daily job `core-hr.import.staging-purge` per tenant at 00:20 tenant time, also written when a tenant is created. Purge locks each batch, re-checks that it is due, erases its encrypted rows and writes one audit row, in one transaction. Active states (`validating`, `committing`) are never purged. Committed employees, batch counts, status and failure summaries are untouched. Failed batches entered `failed` before this migration have no recorded time, so their 30 days start at migration (conservative; recorded in the migration header).
- **Auditor masking (D3a) implemented.** `employee:read-personal` is `masked` for the Auditor. The engine records `masked` as a flag, so it survives a union with a wider role. The personal section is returned redacted, and education and emergency contacts are omitted at this level. Existing tenants: `20261203110000_auditor_personal_masked` changes only the platform's system Auditor role, only when its grant is `all`. Custom roles cloned from Auditor are not changed (see `phase-1-security-exceptions.md` A-1).
- **Finance Executive (D3b) verified, not changed.** Decisions are enforced by the engine: an unassigned step is refused with 409, and so is the requester's own request. Tenant isolation holds. Read visibility is not narrowed (FIN-2, open). The grant is kept as a reviewed temporary exception; see `phase-1-security-exceptions.md`. *(Superseded: FIN-2 was fixed later the same day; see the last section.)*
- **Refresh-token reuse (D2)** preserved: `auth.refresh_reuse`, family revocation and tests unchanged.
- **Reconciliation plan** copied to `context/phase-1-reconciliation-plan.md`.

### Results (candidate, local, embedded Postgres 18 for integration)

- Unit, all workspaces: API 91 files / 1,349 tests passed; web 13 files / 131 tests passed. Run before the OpenAPI description edit; the edited file's suite (13 files / 191 tests, including OpenAPI) passed afterwards.
- Integration, full suite: 33 files; 1,293 passed; 1 expected failure (FIN-2, recorded with `it.fails`); 35 todo; exit 0. The migrations were applied by the test harness, so the new migrations and their backfill ran against a fresh database.
- New tests: `import-retention.test.ts` (10), `masked-reach.test.ts`, `employee-personal-mask.test.ts`, `import-retention.int.test.ts` (4), `auditor-personal-migration.int.test.ts` (3), `finance-approval-authorization.int.test.ts` (5 pass, 1 expected failure), plus one new Auditor test in `employee-record.int.test.ts`.
- `npx prisma validate` and `prisma generate` pass. Workspace lint passes.

### Not done in this pass (still pending, per the brief)

- `prisma migrate dev` drift check on a fresh local database (requires a shadow database; the harness applied the migrations with `migrate deploy`).
- Neon integration run, which CLAUDE.md requires before merging migrations or tenant-scope changes.
- GitHub CI execution, the three negative checks, history secret scan, Neon backup and restore rehearsal.
- Browser walkthrough of the Auditor's personal view and the import screens.
- Owner decisions still open: D1 is implemented on the owner's stated windows, but the owner has not yet signed off on the failed-batch clock backfill; D3a is implemented and needs sign-off; A-1 (custom roles), FIN-2 (Finance visibility), D2b, D4 and D5 are unchanged.
- Files kept, not deleted: `pnpm-workspace.yaml` (unreferenced, untracked, npm ignores it), `context/audit-deps.mjs` (working script that duplicates the CI audit step, misplaced), and the two ZIPs (snapshots of current directories; most files match byte-for-byte; nothing references them). Deletion needs approval.
- Spec 42 remains the active feature. Phase 1 is not accepted.

## FIN-2 fix and Vitest reliability (1 December 2026, original repository, uncommitted)

- **FIN-2 fixed.** `canSeeRequest` no longer treats an org-wide `approval:act` as a read grant; line-management reach (team / targeted), `approval:configure`, `audit:read` at `all`, assignment, delegation and the requester keep visibility. FIN-2 is a normal regression test. Finance deciding an unassigned step is now 404 instead of 409. Details: `phase-1-security-exceptions.md`.
- **Vitest "Cannot read properties of undefined (reading 'config')" root cause.** On Windows, a run started with a lower-case drive letter in its cwd (`c:\…`, as VS Code and some tools start processes) loads Vitest's entry as `file:///c:/…`; the worker evaluates its runner module under that URL, while the Vite server externalizes the test file's `import "vitest"` as `file:///C:/…`. Node's ESM cache keys on the exact URL, so the test file got a second, uninitialised copy of the runner and `describe()` threw. Reproduced deterministically: same command, `C:` cwd passes, `c:` cwd fails (unit and integration alike); only the entry path's casing matters. It looked intermittent because PowerShell and Git Bash `cd` normalise to `C:`.
- **Fix.** `scripts/vitest.mjs` upper-cases the drive letter of the cwd and of Vitest's entry, then starts Vitest; the `test`, `test:watch`, `test:integration`, `test:integration:neon` and `perf:baseline` scripts of `apps/api` and `apps/web` go through it. Running `npx vitest` directly from a `c:\` shell can still hit the bug; use the npm scripts.
- **Concurrent integration runs.** A second run against the same test database used to stop the first run's embedded server (taken for one "left behind by a killed run") and truncate its tables. `global-setup.ts` now takes an exclusive lock (`test-support/run-lock.ts`, a `wx` file in the OS temp folder keyed by the data directory or the Neon host/database, stale locks of dead pids taken over) before touching the server; a second run fails at once with a message naming the holder. Verified with two simultaneous runs.
- Results: FIN-2 file 6/6; four approval files 71/71; `profile-change.int.test.ts` alone 5/5 (and inside the full suite); full integration 33 files, 1,294 passed, 35 todo, 0 expected failures, exit 0; API unit 94 files / 1,383; web unit 13 files / 131; lint + typecheck pass; `prisma validate` passes; `npm run build` passes. OpenAPI unchanged: 144 paths, 166 operations, 18 tags, 77 request bodies.
- Still open: owner sign-offs (D1 import staging retention, D3a Auditor masking, FIN-2 visibility rule, A-1, D2b, D5), GitHub CI, Neon integration run, Neon backup/restore rehearsal, review of the uncommitted changes in this repository. Phase 1 is not accepted; Phase 2 does not start.

## Final pass on the original repository (1 December 2026, evening) — Phase 1 locally verified; formal acceptance pending

Scope: `C:\Users\hkhar\OFFICE\hrms-application` only (branch `feature/40-self-service-requests`, uncommitted). No branch, worktree, commit, push, merge, deployment, Neon or production access. The verification copy is reference only (decision 42-14).

### Changes made in this pass (minimum, each for a verified defect or a missing gate item)

| File | Change | Why |
|---|---|---|
| `.github/workflows/deploy.yml` | Copied unchanged from the verification copy | Spec 42 §4 requires a documentation-only deploy workflow; it was the one candidate file not reconciled (42-14) |
| `apps/web/src/lib/nav-config.ts` (+ test) | "Bulk import" `built: false` → `true` | **Defect:** HR saw a disabled "Coming soon" item for the working Spec 41 page (42-15) |
| `apps/api/src/test-support/route-cases.ts` | `PERMISSION_ROUTES` entries for `employee:import` and `employee:export` | Spec 41 left them `null`, so the permission sweep reported "no route enforces this permission yet" for two guarded permissions; now 10 more passing checks, 2 fewer todos |
| `apps/api/src/integration/bulk-import-export.int.test.ts` | Assertions: export header is directory columns only, no PAN value, `employee.export` audit row by the actor; a PAN held by an existing employee is reported on its own | Spec 41 Testing 4 and 7 had no assertion (implementation was already correct) |
| `context/*`, `CLAUDE.md` | Traceability, decisions 42-14…42-18 and Spec 40/41 sections, owner-decision current-state table, manifest status, current-feature, CLAUDE.md status | Documentation drift (rows still "planned 39", "no purge job exists", "auditor all", "not executed") |
| Local `hrms_dev` database (not a file) | `npm run db:migrate:deploy` applied 7 pending migrations | Dev server answered 500 on Spec 40/41 routes (42-16) |

No product business logic, API contract, Prisma schema or migration changed.

### Verification results

| Check | Result |
|---|---|
| Prisma | `prisma validate` OK; `prisma generate` OK (7.10.1) |
| Migrations on a fresh isolated Postgres 18 (port 54361, scratch data dir, UTF-8 cluster) | 31 migrations applied; `migrate status` up to date; `migrate diff` migrated DB → `schema.prisma`: **no difference**; migration history (shadow DB) → `schema.prisma`: **no difference** |
| Integration, full suite, embedded PG 18 (before this pass's test edits) | **33 files, 1,294 passed, 35 todo, 0 failed, exit 0** (145 s) |
| Integration, files edited in this pass | `bulk-import-export.int.test.ts` 9/9; `permissions.int.test.ts` 190 passed, 26 todo (was 180 / 28) |
| Integration, full suite after all edits | Run 1: 32/33 files, exit 1 — **not a test failure**: the worker running `rls.int.test.ts` died with Windows `0xC0000409` (3221226505), the native crash seen once before on `isolation.int.test.ts`; `rls.int.test.ts` alone then passed 32/32. Run 2 (repeat, unchanged code): **33 files, 1,306 passed, 33 todo, 0 failed, exit 0**. The crash is an environment risk to watch in CI (Linux), not a product defect |
| Browser — walkthrough (Edge headless, web :3000, API :4000, MFA enforcement on) | 44/47 first run; the 3 misses were script errors (nav label is "Bulk import"; a hidden mobile link on desktop) and passed on re-check. Covered: login page at 1366 and 390 px, keyboard-only sign-in, wrong password, session survives reload, `/me` permissions, role-based navigation, employees list/detail, approval chains, requests, import (no horizontal scroll at 390 px), employee lands on `/ess`, employee sees "403 — Access denied" on import/approval chains/directory, logout ends the session, Swagger 18 collapsed groups that open on click. Console errors: 0 |
| Browser — MFA | Super Admin (enrolled factor) gets only the code step, no session (401). Full TOTP round trip on the demo employee: set up via Settings → Security (QR + key), wrong code refused, right code turns MFA on with recovery codes, password alone → code step, password + TOTP → `/ess`, factor turned off again: **7/7** |
| Browser — Spec 39 | Draft with two steps, keyboard reorder ("Move step 2 up" + Enter), remove, reason, sample requester, save, preview naming the approver, publish → version 1 in force: **7/7**, plus the "Bulk import" nav fix seen live |
| Browser — Spec 40 | Legal-name change submitted through the form; "My requests" shows the holder; Reject disabled until a reason is typed; reject leaves the record unchanged; send back; employee withdraws; approval history shown: **8/8** |
| Browser — Spec 41 | Upload → background validation → preview (1 invalid row) → all-or-nothing disabled → partial confirm → job → "2 employees created" with no stale status → export CSV holds directory columns only and the new rows: **5/5** |
| Browser — not covered | Dark theme, screen reader, 390 px for the interactive Spec 39–41 flows (pages checked at 390 px for layout only), Auditor masked view (integration-tested only) |
| Login rate limit | Seen working during the runs: 429 with `Retry-After`, per email and per IP, 15-minute windows |
| API unit | **94 files, 1,383 passed** |
| Web unit | **13 files, 133 passed** (131 + 2 nav regression tests; the new test fails with the old value) |
| Lint (API `tsc --noEmit` + ESLint, web ESLint, shared) | exit 0 (before and after the edits) |
| Production build | `npm run build` exit 0 (`apps/web/.env` supplies `NEXT_PUBLIC_API_URL=http://localhost:4000`) |
| `npm audit --omit=dev` | **0 vulnerabilities**; full tree 7 moderate, dev-only (`minimatch` via `typescript-eslint`) — unchanged |
| Traceability | `verify-traceability.mjs` OK: 225 rows, **39 Done · 15 Partial · 171 Not started** |
| OpenAPI (Spec 43) | 144 paths, 166 operations, 18 tags (all declared), 77 request bodies, 9 public operations; examples validated against the routes' Zod bodies (`examples.test.ts`); `docExpansion: "none"` asserted by `docs-router.test.ts` and seen in the browser (18 collapsed groups) |
| Secret scan | Pattern scan of the 163 changed/untracked files: one hit, AWS's documented example key in instructions (intentional). No `.env`/key file untracked. **Gitleaks history scan not run** (running the earlier-downloaded binary was refused by the session's safety policy) |
| `git diff --check` on the edited files | clean |
| Todo tests | 33 after this pass: 4 named Phase 2/3 acceptance criteria (AC-05/07/09/10); 3 modules with no route yet (attendance, ess, reports); 26 permissions with no route guard — Phase 2/3 (attendance, leave, payroll, report, bank_change, device mapping) or enforced inside services and covered elsewhere (`employee:read-personal`, `field:*`, `document:upload`, `approval:act`). None hides a Phase 1 P0/P1 requirement |

### Gate status after this pass

| Gate | Status |
|---|---|
| A Authorization matrix | **Met (local)** — `prd-matrix-gate.test.ts`, `role-template-matrix.int.test.ts`, `permissions.int.test.ts` (now incl. import/export), FIN-2 regression |
| B Audit completeness | **Met (local)** — ledger + `audit-completeness.int.test.ts`; export audit now asserted |
| C Data acceptance | **Met (local)** — `phase1-acceptance.int.test.ts` in the full run |
| D Performance | **Baseline recorded; target missed** (read p95 ≈ 1.0 s at 100 sessions vs 500 ms); pool stays 10; plan in `perf-baseline.md`. Not re-measured in this pass |
| E Security | **Partial** — local checks done; gitleaks history scan, owner sign-offs (D1, D2, D3a, A-1, FIN-2) open |
| F CI | **Pending (external)** — all CI commands pass locally; no GitHub Actions run, no remote negative checks |
| G Documentation | **Met (local), owner review pending** |
| H Mandatory features | **Met (local)** — no Phase 1 P0/P1 requirement is unimplemented; remaining Partial rows carry a Phase 2+ reason |
| Neon | **Pending** — integration run (required before merging these migrations) and backup/restore rehearsal |

**Phase 1 locally verified; formal acceptance pending.** Phase 2 does not start until the owner closes or defers the items above.

Commands for the owner (none run here):
- `gitleaks git --redact --report-path gitleaks-history.json` at the repository root (history scan; CI runs the same).
- `npm run test:integration:neon` (Neon test branch credentials in `.env`).
- The Neon backup/restore rehearsal and the GitHub Actions steps listed in "Owner verification instructions" above.

## Acceptance verification report (2 December 2026)

Scope: `C:\Users\hkhar\OFFICE\hrms-application`, branch `feature/40-self-service-requests`, uncommitted working tree as found. **No application code, authentication, MFA or permission was changed.** Documentation only: this section, the status line above, and line 3 of `threat-model-phase1.md`. No branch, worktree, commit, push, merge or deployment. No Neon or production database. The local dev database (`hrms_dev`, `.dev-db`) and the existing `.test-db` were not touched apart from a read-only `prisma migrate status`. Every test ran on a **new, separate** embedded Postgres 18 data directory (`apps/api/.test-db-gate-20261202` on port 54371; `apps/api/.test-db-gate-perf-20261202` on port 54372; both gitignored). `EMAIL_PROVIDER=log` was exported for every run (the root `.env` sets `smtp`), so **no real email could be sent**. Logs are in the session scratchpad (`gate/*.log`, `gate/perf-baseline.json`).

### Commands run today and results

| Check | Result |
|---|---|
| `npm run test --workspace=apps/api` | 96 files, **1,404 passed**, exit 0 |
| `npm run test --workspace=apps/web` | 14 files, **135 passed**, exit 0 |
| `npm run test:integration` (isolated DB) | **34 files, 1,367 passed, 33 todo, 0 failed, exit 0** (202 s) |
| Gate-specific unit suites (`prd-matrix-gate`, `audit-route-registry`, access, OpenAPI, MFA, auth) | 21 files, 267 passed |
| `npm run lint` | exit 0 |
| `npm run build` | exit 0 (`apps/web/.env` supplies `NEXT_PUBLIC_API_URL`) |
| `npx prisma validate` | valid |
| `npx prisma migrate status` (dev DB, read-only) | 31 migrations, **up to date**; the integration harness applied all 31 to a fresh database |
| `node scripts/verify-traceability.mjs` | OK — 225 rows, 39 Done · 15 Partial · 171 Not started |
| `npm audit --omit=dev` | **0 vulnerabilities**; full tree 7 moderate, dev-only (unchanged) |
| `git diff --check` | clean (only LF→CRLF notices) |
| `npm run perf:baseline` (isolated DB) | 2 files, 8 passed; baseline file re-run with `PERF_OUT` to capture figures (below) |
| `security-review` on the branch diff | **No finding at or above the threshold** (see criterion 18) |
| GitHub Actions (`gh api …/actions/workflows`, `…/actions/runs`) | **0 workflows, 0 runs** on the remote; `.github/` is **untracked**, so CI has never run |

Performance today (500 employees, 2 entities, 13 MB, concurrency 10): read p95 151–179 ms; write p95 100–212 ms; landing-page API p95 41 ms; ramp p95 368 / 418 / **908** / 1,798 ms at 25 / 50 / 100 / 200 sessions, 0 errors; RLS +0.8 ms (list) / +0.7 ms (count); `resolveAccess` +3.5 ms. Import capacity (5,000 rows): commit 97 s all-or-nothing, 151 s partial, against an 8 min limit; counts reconcile. Consistent with the 2026-12-01 runs (100-session p95 858–936 ms).

### Criteria

Status key: PASS · FAIL · PENDING APPROVAL · NOT VERIFIED · NOT APPLICABLE. "Owner" = Aditya (PRD author; signs off decisions). "Repo owner" = whoever holds GitHub admin and the Neon credentials. "Engineering" = the developer on this branch.

| # | Acceptance criterion | Required result | Actual result | Evidence | Status | Remaining action | Responsible |
|---|---|---|---|---|---|---|---|
| 1 | PRD §18: employees imported with history | 2-entity import with history, reconciled | 300 employees, 3 branches, 14 bad rows, history, as-of, role assignment, policy publish | `phase1-acceptance.int.test.ts` in today's run; `phase-1-acceptance.md` | PASS | — | — |
| 2 | PRD §18: roles enforced by tests (§1 matrix) | Every template × permission matches the PRD §7 fixture; routes allow/deny | 13 templates × 40 keys; every tenant route × 13 templates | `prd-matrix-gate.test.ts` 4/4; `role-template-matrix.int.test.ts`, `permissions.int.test.ts` today | PASS | — | — |
| 3 | PRD §18: audit complete for §13 sensitive actions (§2) | Every mutation route audited or exempt with reason | Ledger complete; HTTP-driven audit assertions | `audit-route-registry.test.ts`; `audit-completeness.int.test.ts` today | PASS | — | — |
| 4 | PRD §18: performance baseline recorded (§3) | Read/write/landing/ramp measured and recorded with date, commit, size, hardware | Measured 2026-12-01 (×2) and today | `perf-baseline.md`; today's figures above | PASS | — | — |
| 5 | §1 AC tests named, Phase 1 scope (AC-01, 02, 03, 04, 06, 08) | Explicit tests named by ID | Present and passing; AC-01/02 salary parts and AC-04 on-leave routing are Phase 2 | `acceptance-criteria.int.test.ts`, `policy.int.test.ts`, `isolation.int.test.ts`, `phase1-acceptance.int.test.ts` | PASS | — | — |
| 6 | §1 AC-05, 07, 09, 10 | Listed "n/a until Phase 2/3" | Named `todo` tests | `acceptance-criteria.int.test.ts` | NOT APPLICABLE | — | — |
| 7 | §3 RLS cost and role-resolution cost recorded | Recorded | +0.8 ms; +3.5 ms | `perf-baseline.md`; today | PASS | — | — |
| 8 | §3 dashboard-equivalent page first content < 2 s | Measured | API side only (41 ms); browser paint never measured | `perf-baseline.md` "Misses" | NOT VERIFIED | Measure with a browser trace, or owner defers until the dashboard exists | Engineering; Owner |
| 9 | §3/§14 read p95 < 500 ms at design load | Met, or miss logged with plan | Miss: 908 ms at 100 sessions, 1.8 s at 200; plan recorded; pool size is not the fix | `perf-baseline.md`; today | PENDING APPROVAL | Owner accepts the miss and plan (the spec says Phase 1 fails on not measuring, not on a miss) | Owner |
| 10 | §4 `ci.yml`: install → lint → test → integration → build → audit → gitleaks | Workflow file with every step | All steps present (integration on embedded PG, decision 42-5) | `.github/workflows/ci.yml` (untracked) | PASS | Commit it (criterion 52) | — |
| 11 | §4 / Testing 4: CI green on a PR | Green GitHub run | **Never run**: 0 workflows, 0 runs on the remote | `gh api` today | NOT VERIFIED | Commit, push a branch, open a PR, record the run URL | Repo owner |
| 12 | Testing 4: failing test, high-severity dependency, planted secret each fail the pipeline | Three red runs | Proven locally only (2026-12-01) | Earlier sections of this file | NOT VERIFIED | Prove on GitHub on a throwaway branch | Repo owner |
| 13 | §4 documentation-only deploy workflow | Present, deploys nothing | Present; manual trigger, no secrets | `.github/workflows/deploy.yml` (untracked) | PENDING APPROVAL | Owner confirms it may be committed | Owner |
| 14 | §4 branch-protection settings listed for the owner | Listed in the PR description | Not written anywhere; no PR exists | grep of `context/`, `docs/`, `.github/` | NOT VERIFIED | Write the list into the PR description; owner applies it | Engineering; Repo owner |
| 15 | §13 secret scanning (gitleaks, history) | No real secret in history | Directory scans only (8 findings, none real); history scan never run | Earlier sections of this file | NOT VERIFIED | `gitleaks git` in CI or by the owner | Repo owner |
| 16 | §13 dependency scan: no high/critical in production | 0 high/critical | 0 vulnerabilities | `npm audit --omit=dev` today | PASS | — | — |
| 17 | §5 threat model | Assets, boundaries, abuse cases, mitigations | Written | `threat-model-phase1.md` | PASS | Owner review (not a spec requirement) | Owner |
| 18 | §5 `security-review` on the branch diff | Review done | Done today on `main...HEAD` plus the uncommitted tree: **no exploitable finding**; one data-integrity note (criterion 45) | This section | PASS | — | — |
| 19 | §5 P1 security items not built, with owners | Listed | Monitoring, incident response, pen test — gate Phase 3 | `threat-model-phase1.md` §4 | PASS | — | — |
| 20 | §6 / Testing 5: 300-employee import → reconciliation → as-of → role assignment → policy publish | Completes; totals match; as-of correct | 8/8 | `phase1-acceptance.int.test.ts` today | PASS | — | — |
| 21 | §6 Neon backup/restore rehearsal ("restore rehearsed") | Rehearsed, timings recorded | Not done (Neon excluded from this session) | `phase-1-acceptance.md` §4 | NOT VERIFIED | Run the procedure in "Owner verification instructions" §3 | Repo owner |
| 22 | §6 AU-16 weekly backup verification listed as ops | Listed, not built | Listed | `phase-1-acceptance.md`; traceability AU-16 | PASS | — | — |
| 23 | §7 `project-overview.md` and `coding-standards.md` reconciled | Sections rewritten | Done | Files | PASS | — | — |
| 24 | §7 `CLAUDE.md` project status | Updated | Says Phase 1 not accepted, 40/41 uncommitted | `CLAUDE.md` | PASS | — | — |
| 25 | §7 / Testing 6: traceability, every Done row's test names its ID | Script passes | OK, 225 rows | `verify-traceability.mjs` today | PASS | — | — |
| 26 | Notes: risk "workflow engine over-building" (delivered scope vs specs 37–40) | Comparison recorded | No written comparison found | grep of `context/` | NOT VERIFIED | Write a short scope comparison | Engineering |
| 27 | Notes: risk "employee model cannot express effective-dated change" | Spec 35 tests pass | Pass | `employment-history.int.test.ts` today | PASS | — | — |
| 28 | Testing 1: change one grant → matrix fails naming role/permission | Fails, then green on revert | Negative run 2026-12-01; the "identifies the exact role and permission" test passes today | `prd-matrix-gate.test.ts` | PASS | — | — |
| 29 | Testing 2: unaudited mutation route → audit test fails naming it | Fails naming the route | Negative run 2026-12-01; registry test passes today | `audit-route-registry.test.ts` | PASS | — | — |
| 30 | Testing 3: perf script twice with comparable numbers | Comparable | Three runs (2× 2026-12-01, 1× today) within run-to-run noise | `perf-baseline.md`; today | PASS | — | — |
| 31 | Testing 7: no stale `super_admin`-as-platform, five-fixed-roles or attendance-only statements | None | Only historical mentions ("replaced the five fixed roles") | grep today | PASS | — | — |
| 32 | Testing 8: `npm run test` | Pass | 1,404 + 135 passed | Today | PASS | — | — |
| 33 | Testing 8: `npm run test:integration` | Pass | 34 files, 1,367 passed, 0 failed | Today | PASS | — | — |
| 34 | Testing 8: `npm run lint` | Pass | exit 0 | Today | PASS | — | — |
| 35 | Testing 8: `npm run build` | Pass | exit 0 | Today | PASS | — | — |
| 36 | Testing 8: `prisma migrate status` clean | Clean | Up to date (dev DB, read-only); a fresh DB applies all 31 | Today | PASS | — | — |
| 37 | Area: authentication, sessions, MFA, refresh-token reuse | Tests pass | Pass | `sessions`, `auth-hardening`, `mfa` int; `service.refresh-reuse.test.ts` | PASS | — | — |
| 38 | Area: tenant isolation (scoped client + RLS, 404 cross-tenant) | Tests pass | Pass | `isolation`, `rls`, `tenant-scope` int | PASS | — | — |
| 39 | Area: roles and permissions per route, field protection, Auditor masking | Tests pass | Pass | `permissions`, `roles`, `role-admin`, `employee-record`, `auditor-personal-migration` int | PASS | — | — |
| 40 | Area: employee management (record, history, import/export, retention) | Tests pass | Pass | `employee-record`, `employment-history`, `bulk-import-export`, `import-validation-job`, `import-retention` int | PASS | — | — |
| 41 | Area: approvals (engine, delegation/SLA, chains, self-service, FIN-2) | Tests pass | Pass | `approvals`, `approval-delegation`, `approval-chains`, `profile-change`, `finance-approval-authorization` int | PASS | — | — |
| 42 | Area: notifications, incl. AC-06 email provider outage; no real email sent | Tests pass; nothing sent | Pass; `EMAIL_PROVIDER=log` forced | `notifications`, `acceptance-criteria` int | PASS | — | — |
| 43 | Area: Swagger / OpenAPI (spec 43) | Every route described; guards match; docs gated | Pass | `openapi.test.ts`, `docs-router.test.ts`, `examples.test.ts`, `response-examples.test.ts`; `openapi-responses.int.test.ts` | PASS | — | — |
| 44 | Browser walkthrough on the current tree (CLAUDE.md workflow step 4) | Walkthrough passes | 47 + 7 + 7 + 8 + 5 checks passed 2026-12-01; the sign-in response (decision 43-1) and the theme provider changed afterwards; not re-run today | Earlier sections of this file | NOT VERIFIED | Re-check sign-in (with and without MFA) and one page per role | Engineering |
| 45 | Import history commit matches validation (Spec 41, AC-08) | Commit resolves the same records validation did | **Defect.** Validation resolves `toBranch` by name under the legal entity (`import-service.ts:405`); commit resolves by name only (`:733`). With two entities that share a branch name, a validated batch can pick the other entity's branch; `employment-history-service.ts:159` then refuses it, so the all-or-nothing commit fails (no wrong data is written). Confirmed by reading the code; not reproduced by a test | Code references | FAIL | Fix in a `fix/` branch (match on `legalEntityId` as line 405 does, plus a test) — **needs authorization** — or log a deferral with a reason | Engineering; Owner |
| 46 | Neon integration run (CLAUDE.md: required before merging migrations / tenant-scope changes) | `npm run test:integration:neon` green | Not run (Neon excluded) | — | NOT VERIFIED | Run against the Neon test branch and record it | Repo owner |
| 47 | D1 import staging retention (30 d / 7 d, migration-time clock) | Owner sign-off | Implemented and tested; not signed | `phase-1-owner-decisions.md` | PENDING APPROVAL (blocking) | Sign off, or name other periods | Owner |
| 48 | D2 refresh-token reuse audit | Owner confirms the fix | Implemented and tested; not confirmed | Same | PENDING APPROVAL (blocking) | Confirm | Owner |
| 49 | D3a Auditor personal data masked | Owner sign-off | Implemented and tested; not signed | Same | PENDING APPROVAL (blocking) | Sign off | Owner |
| 50 | A-1 custom roles cloned from Auditor | Owner decision per tenant | Unchanged by design | `phase-1-security-exceptions.md` | PENDING APPROVAL (blocking) | Decide | Owner |
| 51 | D3b / FIN-2 Finance Executive visibility | Owner confirms the rule | Fixed and tested; not confirmed | `phase-1-owner-decisions.md` | PENDING APPROVAL (blocking) | Confirm | Owner |
| 52 | Commit of the uncommitted Spec 40–43 work (incl. `.github/`, 7 migrations) | Owner permits the commit after review | Not committed; needed before criteria 11–15 can run | `git status` | PENDING APPROVAL (blocking) | Review; approve the commit on a branch | Owner |
| 53 | D2b six audit exemptions | Accept | Not signed | `phase-1-owner-decisions.md` | PENDING APPROVAL | Accept | Owner |
| 54 | D4 one Neon run as integration evidence | Accept | Not signed | Same | PENDING APPROVAL | Accept and authorise the run | Owner |
| 55 | D5 young patched versions + dev-only moderate findings | Sign off with a review date | Not signed | Same | PENDING APPROVAL | Sign off | Owner |
| 56 | Implementation decisions 42-1…42-18 and the Spec 40/41 decisions | Owner sign-off | "All pending owner sign-off" | `decisions-made.md` | PENDING APPROVAL | Sign off | Owner |
| 57 | Legal, client or third-party approvals for Phase 1 | — | Spec 42 names none; the pen test gates Phase 3; legal review is spec 44 (Phase 2) | Spec 42; `threat-model-phase1.md` §4 | NOT APPLICABLE | — | — |

### Totals

57 criteria: **33 PASS · 1 FAIL · 12 PENDING APPROVAL · 9 NOT VERIFIED · 2 NOT APPLICABLE.**

- **Technical blockers:** 45 (the import branch-lookup defect: fix or deferral). Also 11, 12, 14 and 15 (GitHub CI, negative checks, branch protection, history secret scan), which wait on commit approval (52); 21 and 46 (Neon rehearsal and Neon run), which need owner credentials; 8, 26 and 44 (browser first-content time, scope comparison, browser re-check).
- **Approval blockers:** 47–52 block acceptance. 9, 13 and 53–56 need sign-off but do not block on their own.

**Feature 42 cannot be formally accepted, and Phase 1 is not accepted.** Spec 44 says building 45+ starts only once 42 is green, so **Phase 2 Feature 45 is not authorized to begin.** Spec 42 stays the active feature; nothing was marked complete.

## Acceptance verification report (3 December 2026)

Scope: `C:\Users\hkhar\OFFICE\hrms-application`, branch `feature/40-self-service-requests`, uncommitted working tree. No branch, worktree, commit, push, merge or deployment; no Neon or production database; SMTP settings and MFA configuration untouched. Tests ran on new, separate embedded Postgres 18 data directories (`apps/api/.test-db-gate-20261203` :54381, `.test-db-gate-ci-sim-20261203` :54383, `.test-db-gate-perf-20261203` :54385; all gitignored) with `EMAIL_PROVIDER=log` exported, so no email could be sent. The developer's dev servers (:3000/:4000) and `hrms_dev` were left running and unchanged; browser checks used a separate production build (:3300) and built API (:4300, in-API worker off, `EMAIL_PROVIDER=log`) against `hrms_dev`, both stopped afterwards, and the web build was then rebuilt with the normal settings. Logs: session scratchpad `gate3/`.

### Changes made (minimum; each for a confirmed defect)

| File | Change | Decision |
|---|---|---|
| `apps/api/src/modules/core-hr/import-service.ts` | History commit resolves `toBranch` under the legal entity exactly as validation does (shared `lookupHistoryBranch`); a branch that no longer resolves at commit is refused with 409 | 42-19 (criterion 45) |
| `apps/api/src/integration/bulk-import-export.int.test.ts` | 3 regression tests (same branch name in two entities: fallback entity; explicit target entity; branch renamed between validation and commit → nothing written). Failure-suite trigger transaction timeout 5 s → 20 s | 42-19, 42-21 |
| `apps/api/src/integration/jobs.int.test.ts` | AU-14 queue-summary test no longer races other files' jobs | 42-21 |
| `.github/workflows/ci.yml` | Integration step gets test-only env values; without them every integration file fails on a runner (no `.env`) | 42-20 |
| `context/*` | This report, `perf-baseline.md` (bottleneck diagnosis, browser first content), `phase-1-owner-decisions.md` (approval checklist), decisions 42-19…42-24 | — |

**Negative proof of the import fix:** with the old name-only lookup restored temporarily, all 3 new tests failed (a validated batch ended `failed`); with the fix they pass.

### Commands run and results

| Check | Result |
|---|---|
| Import suites, serial (`bulk-import-export`, `phase1-acceptance`, `import-validation-job`, `import-retention`, `employment-history`, `audit-completeness`) | 6 files, **67/67** |
| `npm run test:integration` (full, isolated DB, after the import fix) | **34 files, 1,370 passed, 33 todo, 0 failed, exit 0** (1,367 + 3 new) |
| Full suite with the CI env values (simulated runner) | Run 1: 1 failure — AU-14 queue-summary race (fixed, 42-21). Run 2: **34 files, 1,370 passed, exit 0**. Run 3: worker killed by the Windows native crash `0xC0000409` in `audit-v2.int.test.ts` (no assertion failed; the file then passed alone 27/27) — the known Windows-only issue, not expected on Linux CI |
| CI runner without `.env` (simulated) | Before the fix: integration fails at env validation, 0 tests run. Unit: only files with their own defaults affected → unit job is fine |
| `npm run test --workspace=apps/api` | 96 files, **1,404 passed** |
| `npm run test --workspace=apps/web` | 14 files, **135 passed** |
| `npm run lint` (API `tsc --noEmit` + ESLint, web, shared) | exit 0 |
| `npm run build` | exit 0 |
| `npx prisma validate` | valid |
| `node scripts/verify-traceability.mjs` | OK — 225 rows, 39 Done · 15 Partial · 171 Not started |
| `npm audit --omit=dev --audit-level=high` | **0 vulnerabilities** |
| `git diff --check` | clean |
| Gitleaks 8.30.1, **git history** (`gitleaks git --redact`) | 102 commits; 8 findings in 4 files, **all intentional test data** (TOTP test secret, RFC 6238 vector, a test password, the common-password denylist); no real secret. Commit `63ab4ad` (not on `main`) carries them, so CI's scan would fail a PR from this branch until the owner approves the prepared `.gitleaksignore` (8 fingerprints; checklist 8d) |
| Browser walkthrough (production build, Edge headless) | **34/34** — criterion 44 |
| Browser first content | FCP/LCP p95 ≤ 292 ms — criterion 8 |
| Perf bottleneck diagnosis | Event loop saturated; 2 API processes → p95 401 ms — criterion 9 |

### Approval engine scope comparison (criterion 26; Spec 42 risk "workflow engine over-building")

Sources: PRD §6.2 (`hrms-prd.md` 230–249), module R "P0, Phase 1, extended in 5", §18 risk; traceability; specs 37–40; `lib/approvals/`, `modules/approvals/`.

| PRD ID | Requirement | Priority | Delivered (evidence) | Phase |
|---|---|---|---|---|
| APR-001 | Chains per request type; steps by manager, dept head, role, amount, location `[Config]` | P0 | **Partial** — versioned chains; manager / dept head / role / named user; one-comparator condition. No location step (`chains.ts`, `conditions.ts`; `approvals.int`, `approval-chains.int`) | 1 (location: no spec yet) |
| APR-002 | No self-approval, no approval by requester's subordinates | P0 | Done (`routing.ts`; `approvals.int`) | 1 |
| APR-003 | Date-range delegation, marked in history | P0 | Done (`delegation.ts`; `approval-delegation.int`) | 1 (substitute suggestions: 63) |
| APR-004 | SLA timers, reminders, auto-escalation | P0 | **Partial** — 50/90/100 %, `sla-scan`; calendar hours, not working time | 1 (working time: 63) |
| APR-005 | Approve / reject with comment / send back | P0 | Done (`routes.ts`; `approvals.int`) | 1 |
| APR-006 | Immutable history once closed | P0 | Done (DB trigger; `approvals.int`) | 1 |
| APR-007 | Bulk approval for low-risk types | P1 | **Partial** — mechanism + `lowRisk` flag; no production type is low-risk (40-3) | 1 |
| APR-008 | Visual builder / Automation Studio | P3 | Not started, on purpose | 5 |
| HRO-003 | Workflow builder: basic form (P1), visual (P3) | P1/P3 | Basic form done (`chain-service.ts`, `chain-preview.ts`) | 1 / later |
| AU-04, NT-01–04 | Escalation audit; submitted / reminder / breach / decided notices | P0 | Done (`approval-delegation.int`, `jobs.int`, `approvals.int`) | 1 |
| SSP-002, MGR-001 | Requester sees holder and escalation; manager inbox | P1 | Partial — `profile_change` only; other request types arrive with specs 54, 60, 61, 66 | 1, then 2 |
| EMP-004 | Sensitive profile edits go through approval | P1 | Done (`profile-change-service.ts`; `profile-change.int`) | 1 |
| AC-04 | Approver on leave / gone → delegate or next approver | AC | Partial — "has left" and delegation done; on-leave routing is spec 63 | 2 |

**Beyond the PRD / specs 37–40:** none found. Checked all 18 approval routes (each maps to spec 37, 38, 39 or 40), every `registerApprovalOutcome` (one production source type, `profile_change`; the rest are test-only), the condition language (one comparator; no rule language, triggers, actions or delays), and the SLA thresholds (constants, not settings). Items that look like extras are required infrastructure or spec-defined: the `permission` delegation kind (in spec 38's schema; creation refused, 38-1), `waiting`/`sent_back`/`cancelled` step states (needed by APR-005), the `decided` inbox filter (MGR-001), the 10-step cap (spec 39 "sane limit"), bulk approve (APR-007). Two plan differences add no engine scope: address changes require approval (40-1, stricter), and the inbox / requests screens arrive in Phase 1 by spec 40 although PRD §18 lists them for Phase 2. **Conclusion:** the engine is within scope; the real gaps are under-delivery recorded as Partial (APR-001 location, APR-004 working time, AC-04 on-leave), each with a later spec except APR-001 location and APR-007's real low-risk type, which have none yet.

### Neon acceptance — execution checklist (NOT run; needs authorisation)

Prerequisites: owner authorisation (checklist 8b); the **dedicated Neon test branch** only, never the production branch; `DATABASE_URL_TEST` (branch owner), `DATABASE_URL_TEST_APP`, `DATABASE_URL_TEST_PLATFORM` and `TEST_DB_ALLOWED_HOST` point at that branch (the harness refuses any other host); no one else running against it (`run-lock`); `EMAIL_PROVIDER=log` exported; the current work committed (checklist 6) so the run names a commit. The harness **truncates** the target database, so never point it at a branch whose data matters.

A. Integration run (criterion 46)
1. `git rev-parse HEAD` → record the commit.
2. `cd apps/api && EMAIL_PROVIDER=log npm run test:integration:neon 2>&1 | tee neon-int.log` (slow).
3. Record files / passed / todo / failed / exit code / duration here. Any failure: stop and record; do not retry blindly.

B. Backup / restore rehearsal (criterion 21) — restore always into a **new** branch, never over an existing one
1. Record the source (test) branch name and id; record time T0 (UTC).
2. As the branch owner, record row counts: `SELECT (SELECT count(*) FROM "Tenant"), (SELECT count(*) FROM "Employee"), (SELECT count(*) FROM "AuditLog"), (SELECT count(*) FROM "_prisma_migrations");`
3. Create a branch from the source at T0 (Neon console → Branches → Create branch → parent = test branch, point in time = T0, name `restore-rehearsal-YYYYMMDD`; or `neonctl branches create --parent <test-branch> --name restore-rehearsal-YYYYMMDD --parent-timestamp <T0>`). Time creation to ready.
4. With the new branch's connection strings (in the shell only, not `.env`): repeat the counts (must equal step 2) and run `npx prisma migrate status` with the owner URL (must be up to date). Start to first successful query = observed RTO; T0 vs latest restorable point = RPO.
5. Optionally run `npm run test:integration:neon` against the restored branch (it truncates that branch — acceptable, it is disposable).
6. Delete `restore-rehearsal-YYYYMMDD`; confirm the source branch is unchanged (counts).
7. Record branch ids, timings, counts, results and who ran it here; AU-16 (weekly verification) stays an ops item.

### Branch-protection settings for `main` (criterion 14; for the PR description; the repo owner applies them)

Require a pull request before merging (≥ 1 approving review, dismiss stale approvals on new commits, require conversation resolution); require status checks to pass and branches to be up to date — `ci / quality` and `ci / integration`; block force pushes and branch deletion; apply to administrators; restrict direct pushes to `main`. Also enable GitHub secret scanning with push protection and Dependabot alerts. CI uses Node 22 (local runs used Node 24.15) — watch the first run.

### Criteria (3 December 2026)

Status: PASS · FAIL · PENDING APPROVAL (PA) · NOT VERIFIED (NV) · NOT APPLICABLE (NA). Owner = Aditya; Repo owner = GitHub admin / Neon credential holder; Engineering = developer on this branch. "Today" = the command results above.

| # | Requirement | Evidence | Actual result | Previous | Status | Remaining work | Responsible |
|---|---|---|---|---|---|---|---|
| 1 | §18 employees imported with history | `phase1-acceptance.int` (full run today) | 300 employees, 2 entities, history, reconciled | PASS | PASS | — | — |
| 2 | §18 roles enforced (§7 matrix) | `prd-matrix-gate`, `role-template-matrix.int`, `permissions.int` | Pass | PASS | PASS | — | — |
| 3 | §18 audit complete for §13 actions | `audit-route-registry`, `audit-completeness.int` | Pass | PASS | PASS | — | — |
| 4 | §18 performance baseline recorded | `perf-baseline.md` (+ diagnosis today) | Recorded | PASS | PASS | — | — |
| 5 | AC-01/02/03/04/06/08 named tests (Phase 1 parts) | `acceptance-criteria.int` etc. | Pass | PASS | PASS | — | — |
| 6 | AC-05/07/09/10 | named `todo` tests | Phase 2/3 | NA | NA | — | — |
| 7 | RLS and role-resolution cost recorded | `perf-baseline.md` | +0.8 ms; +3.5 ms | PASS | PASS | — | — |
| 8 | §3 first content < 2 s | `perf-baseline.md` § Browser first content | FCP/LCP p95 216–292 ms on the production build (Edge, cold cache, 7 samples per page, local) | NV | **PASS** | Re-measure throttled on the production stack; on the real dashboard later | Engineering |
| 9 | §3/§14 read p95 < 500 ms at design load (or miss + plan) | `perf-baseline.md` § Bottleneck diagnosis | 1 process: 675–1,035 ms at 100 sessions (miss); cause: event loop saturated; 2 processes 401 ms, 4 processes 309 ms | PA | PA | Owner decides checklist 7; re-measure on the chosen deployment shape | Owner |
| 10 | §4 `ci.yml` with every step | `.github/workflows/ci.yml` | All steps; integration env defect fixed (42-20) | PASS | PASS | Commit (criterion 52) | — |
| 11 | §4 CI green on a PR | — | Never run on GitHub | NV | NV | Commit, push, PR, record run URL | Repo owner |
| 12 | Failing test / vulnerable dependency / planted secret each fail CI | Local proofs (2026-12-01) | Remote not run | NV | NV | Prove on GitHub on a throwaway branch | Repo owner |
| 13 | §4 documentation-only deploy workflow | `.github/workflows/deploy.yml` | Present, deploys nothing | PA | PA | Checklist 8f | Owner |
| 14 | §4 branch-protection settings listed | Section above | Listed in this file; no PR exists to carry them | NV | PA | Copy into the PR description once the commit is approved (52); repo owner applies (8e) | Engineering; Repo owner |
| 15 | §13 secret scanning of history | `gitleaks git --redact`, 102 commits | 8 findings, all intentional fixtures; no real secret | NV | **PASS** | CI scan will flag the fixtures until 8d is approved | Owner (8d) |
| 16 | §13 no high/critical production dependency | `npm audit --omit=dev` today | 0 | PASS | PASS | — | — |
| 17 | §5 threat model | `threat-model-phase1.md` | Written | PASS | PASS | Owner review (8h) | Owner |
| 18 | §5 `security-review` on the diff | 2 Dec review | No finding at threshold; today's change is a lookup tightening, test files and a CI env block (no new route, permission or data flow) | PASS | PASS | — | — |
| 19 | §5 P1 security items listed with owners | `threat-model-phase1.md` §4 | Listed | PASS | PASS | — | — |
| 20 | §6 300-employee import → reconciliation → as-of → role → policy | `phase1-acceptance.int` | 8/8 | PASS | PASS | — | — |
| 21 | §6 Neon backup/restore rehearsed | Checklist B above | Not run (needs authorisation) | NV | NV | Run checklist B | Repo owner |
| 22 | AU-16 weekly backup check listed as ops | `phase-1-acceptance.md` | Listed | PASS | PASS | — | — |
| 23 | §7 project-overview / coding-standards reconciled | Files | Done | PASS | PASS | — | — |
| 24 | §7 `CLAUDE.md` status | `CLAUDE.md` | Phase 1 not accepted | PASS | PASS | — | — |
| 25 | Traceability script | `verify-traceability.mjs` today | OK | PASS | PASS | — | — |
| 26 | Risk: workflow-engine over-building | Section above | No over-building; Partials recorded | NV | **PASS** | — | — |
| 27 | Risk: effective-dated change | `employment-history.int` today | Pass | PASS | PASS | — | — |
| 28 | Testing 1: grant change → matrix fails naming it | `prd-matrix-gate` | Pass | PASS | PASS | — | — |
| 29 | Testing 2: unaudited route → fails naming it | `audit-route-registry` | Pass | PASS | PASS | — | — |
| 30 | Testing 3: perf twice, comparable | `perf-baseline.md` | Comparable (today's diagnosis consistent: 922–1,035 ms) | PASS | PASS | — | — |
| 31 | Testing 7: no stale statements | grep (2 Dec) | None | PASS | PASS | — | — |
| 32 | Testing 8: `npm run test` | Today | 1,404 + 135 | PASS | PASS | — | — |
| 33 | Testing 8: `npm run test:integration` | Today | 1,370 passed, exit 0 | PASS | PASS | — | — |
| 34 | Testing 8: lint | Today | exit 0 | PASS | PASS | — | — |
| 35 | Testing 8: build | Today | exit 0 | PASS | PASS | — | — |
| 36 | Testing 8: migrations clean | `prisma validate` today; 31 migrations applied to fresh DBs by the harness | Clean | PASS | PASS | — | — |
| 37 | Auth, sessions, MFA, refresh reuse | `sessions`, `auth-hardening`, `mfa` int (full run) | Pass | PASS | PASS | — | — |
| 38 | Tenant isolation (scoped client + RLS, 404) | `isolation`, `rls`, `tenant-scope` int | Pass | PASS | PASS | — | — |
| 39 | Roles per route, field protection, Auditor masking | `permissions`, `roles`, `employee-record`, `auditor-personal-migration` int | Pass | PASS | PASS | — | — |
| 40 | Employee management incl. import/export, retention | Import suites + full run | Pass (+3 tests) | PASS | PASS | — | — |
| 41 | Approvals (engine, delegation/SLA, chains, self-service, FIN-2) | Approval int files | Pass | PASS | PASS | — | — |
| 42 | Notifications incl. AC-06; no real email | `notifications`, `acceptance-criteria` int; `EMAIL_PROVIDER=log` forced | Pass; nothing sent | PASS | PASS | — | — |
| 43 | OpenAPI (spec 43) | OpenAPI unit tests today; no route changed | Pass | PASS | PASS | — | — |
| 44 | Browser walkthrough on the current tree | `gate3/browser-prod/browser-results.json`, screenshots | **34/34**: Platform Admin (login, console, tenants list → detail, tenant API 403); Super Admin (login, Settings); HR (login shape, httpOnly cookies, no token in the JSON body, employees list, search, detail, import, requests, platform API 403, `/admin` refused); Employee (lands on `/ess`, `/me`, own requests; UI refuses import, approval chains and the directory; API refuses export and jobs with 403); anonymous redirect + 401. Login response: `{ ok, mfaRequired, user { id, name, email, role, status, tenantId, employeeId, employeeName, employeeCode, mfa { enrolled, required, enrollmentRequired } }, tenant }` (platform admin: `tenant` null). 17 console errors, all failed resource loads from the 2 low-severity UI defects in 42-24 | NV | **PASS** | Not re-checked today: the MFA code step in the browser (no account in `hrms_dev` currently has a factor; credentials and MFA were not modified; MFA is covered by `mfa.int`), 390 px, dark theme, screen reader | Engineering |
| 45 | Import history commit matches validation (AC-08) | 42-19; 3 new tests; negative proof | Fixed | FAIL | **PASS** | — | — |
| 46 | Neon integration run | Checklist A above | Not run (needs authorisation) | NV | NV | Run checklist A | Repo owner |
| 47 | D1 import staging retention | `phase-1-owner-decisions.md` checklist 1 | Implemented, tested | PA | PA (blocking) | Sign off | Owner |
| 48 | D2 refresh-token reuse audit | Checklist 2 | Implemented, tested | PA | PA (blocking) | Confirm | Owner |
| 49 | D3a Auditor personal data masked | Checklist 3 | Implemented, tested | PA | PA (blocking) | Sign off | Owner |
| 50 | A-1 custom roles cloned from Auditor | Checklist 3 | Unchanged by design | PA | PA (blocking) | Decide | Owner |
| 51 | D3b / FIN-2 Finance visibility | Checklist 5 | Fixed, tested | PA | PA (blocking) | Confirm | Owner |
| 52 | Commit of the uncommitted work | Checklist 6 | Not committed | PA | PA (blocking) | Approve | Owner |
| 53 | D2b six audit exemptions | Checklist 8a | — | PA | PA | Accept | Owner |
| 54 | D4 Neon run as evidence | Checklist 8b | — | PA | PA | Accept + authorise | Owner |
| 55 | D5 dependency versions | Checklist 8c | — | PA | PA | Sign off | Owner |
| 56 | Decisions 42-1…42-24, Spec 40/41 decisions | Checklist 8g | — | PA | PA | Sign off | Owner |
| 57 | Legal / client / third-party approvals | Spec 42 names none | — | NA | NA | — | — |
| 58 | **New:** D6 Auditor document copies (no `document:view` today) | Checklist 4 | Current: the Auditor opens no document | — | PA (blocking) | Decide | Owner |
| 59 | **New:** secret-scan allowlist for the 8 fixtures | Checklist 8d; `gitleaksignore.proposed` (scratchpad) | Prepared, not applied | — | PA | Approve, then add `.gitleaksignore` | Owner |

### Totals

59 criteria: **38 PASS · 0 FAIL · 15 PENDING APPROVAL · 4 NOT VERIFIED · 2 NOT APPLICABLE** (2 December: 57 criteria — 33 · 1 · 12 · 9 · 2).

- **Technically complete locally:** every criterion that can be proven on this machine passes; no FAIL remains.
- **Not verified (external):** 11, 12 (GitHub CI and its negative checks; need the commit, 52), 21, 46 (Neon; need authorisation, 8b).
- **Pending approval:** blocking — 47–52 and 58; non-blocking — 9, 13, 14, 53–56, 59.

**Feature 42 is not complete and Phase 1 is not accepted.** Spec 44 lets 45+ start only once 42 is green, so **Feature 45 is not authorised to begin.** Spec 42 stays the active feature.

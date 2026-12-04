# Spec 41 progress

Status: **In progress** on `feature/41-bulk-import-export`, based on `f3b6f47` (Specs 34, 35 and 29 dependencies are present).

## Increment 1: bounded CSV parser

- Added `apps/api/src/modules/core-hr/import-csv.ts` with 5 MB and 5,000 row limits, UTF-8/BOM support, Windows-1252 conversion warning, blank-line handling, strict duplicate-header/row-width checks, and RFC 4180 quoting support.
- Added focused tests for the parser, limits and malformed inputs.
- Focused test result after output-safety additions: 1 file, 5 tests passed.
- Parser also rejects malformed quote endings and exposes shared CSV cell/line encoders that quote values and neutralize spreadsheet formula prefixes.

## Increment 2: scoped employee export

- Added `GET /api/core-hr/employees/export`, guarded by `employee:export`, constrained by the existing `employee:read` directory scope, filters and a 5,000-row cap.
- Export includes directory fields only. Protected employee sections are never selected. CSV output is quoted and formula-safe; export is written to the tenant audit log with row count and filters.
- Added the permission-aware Export CSV button to the employees directory, using the existing API download helper and toast/error conventions.
- Added OpenAPI documentation and route permission coverage.
- Tests: parser 5/5, OpenAPI 17/17, isolated PostgreSQL `isolation.int.test.ts` 335/335. API lint and web lint passed.
- The integration harness rejected an initial temporary configuration where app/test URLs shared a host; rerun with a separate local app endpoint passed and used embedded PostgreSQL for the suite. No development database was used.

## Increment 3: batch persistence and RLS foundation

- Added `ImportBatch` and `ImportRow`, lifecycle enums, tenant ownership, uploader relation, unique row numbering, counts, status indexes, and a tenant-composite FK. Staged data is represented by a JSON field intended for encrypted values; encryption/write/retention service logic remains to be implemented.
- Added additive migration `20261127120000_bulk_import_export` with database checks, runtime grants and forced tenant RLS. Registered both models in the tenant query extension, test factory/cleanup, RLS table inventory and tenant-scope readers.
- Added a constrained `TEST_DB_DIR` override to the embedded integration harness so a clean disposable database can be initialized without deleting a failed test directory. It only accepts a `.test-db*` directory directly under `apps/api`.
- `npx prisma format`, `npx prisma generate`, and `npx prisma validate` passed.
- `embedded-db.test.ts`: 19/19; RLS and tenant-scope integration files: 83/83 on a fresh isolated embedded PostgreSQL directory; API and web lint passed.
- The first migration attempt found that PostgreSQL requires the referenced composite unique index before creating `ImportRow`; the migration order was fixed. A later fresh run applied the migration and both isolation suites passed.

## Increment 4: employee import workflow

- Added encrypted row staging using the existing AES-GCM field encryption provider with `ImportRow` tenant/table/column context. Uploaded CSV contents are not written to logs or validation messages. Rows are erased on successful commit or cancellation; the user-facing cancellation path is available only before commit. No retention duration was invented.
- Added employee CSV upload, validation preview, batch status, commit, results and cancel endpoints, all behind `employee:import` and tenant context. Upload uses a route-specific 5 MB raw body limit and performs no employee writes.
- Validation checks shared `employeeInputSchema` rules, required name/date/entity, tenant-local organizational references, branch/entity relationship, file/database duplicates for employee code/email/phone, manager references and reporting cycles. Preview returns row/column/static reason only.
- Commit locks the batch row, checks lifecycle state, revalidates each row and uses `createEmployeeInTransaction`, preserving employee code policy, org checks, contact duplicate rules, join history and normal `employee.create` audit marked with `source=import`. A batch audit records mode, counts and file hash. Partial-mode rows depending on a skipped manager now receive a skip reason. Commit and cancellation erase staged payloads in the same transaction.
- Added the `/core-hr/import` permission-gated UI for upload, validation, mode selection, confirmation, processing and created/skipped results. Updated the results view to show skipped-row explanations.
- Added route OpenAPI entries, permission guard coverage, tenant scope inventory and audit record registry for `ImportBatch`.

### Verification in this increment

- `npm run lint --workspace=apps/api`: passed; `npm run lint --workspace=apps/web`: passed.
- API unit suite with bounded workers: 83 files, 1,307 tests passed. Focused parser/OpenAPI/tenant-scope/record-registry run: 4 files, 41 tests passed. Parser tests: 5/5.
- `npx prisma validate --schema prisma/schema.prisma`: passed. `npm run build --workspace=apps/api`: passed.
- Web production build: Turbopack cannot traverse the worktree's external `node_modules` junction. Retried with Webpack; compilation passed, then TypeScript failed in existing `src/app/(dashboard)/core-hr/employees/[id]/record-sections.tsx` because the bank-account status label map omits `rejected` and `withdrawn`.
- Latest `npm run test:integration --workspace=apps/api -- --maxWorkers=4` did not run integration cases: embedded PostgreSQL global setup failed with `uv_os_get_passwd returned ENOMEM`. Earlier isolated RLS/tenant-scope runs passed before the import service was added; they do not verify this increment's workflows.
- `git diff --check`: passed at the time of review. No browser verification was performed.

## Increment 5: history import, reports, duplicate protection, and full verification

- Completed employment-history CSV upload, preview and transactional commit through the extracted Spec 35 transaction helper. Supported event inputs are validated against tenant-local employee/reference data; joins are checked against the existing join event rather than duplicated. Effective dates, supplied prior values, manager self-reference, duplicate employee/date events, and service-level locked-period/reporting rules are checked.
- Added employee and history template downloads with tenant-specific organization reference notes and field/date instructions. Added error CSV and reconciliation CSV endpoints, null counts, created/affected employee reporting, and frontend download controls.
- Reused Spec 27/34 field protection for optional PAN: the file preview uses the existing keyed hash for same-tenant and same-file duplicate checks; commit stores PAN encrypted through the existing statutory-identifier service and permission. PAN values are omitted from preview/error responses and error CSV source columns. The HR integration test verifies duplicate PAN values never appear in reports.
- Added isolated PostgreSQL integration coverage for employee import through audit/reconciliation, all-or-nothing blocking, partial commit with actual row-count reconciliation, cancellation/erasure, employment-history promotion/as-of behavior through the service, templates, existing/file/cross-tenant PAN duplicate behavior, export permission/formula behavior, cross-tenant batch isolation, and the route isolation manifest. Successful rows are erased after commit; skipped source rows remain encrypted so the post-commit error CSV can include the original row. `ROUTE_CASES` now covers every Spec 41 endpoint.
- Fixed join-event type narrowing and the Next worktree package resolution. The root build now runs with Turbopack and includes the API build; no package versions changed. Required build environment: `NEXT_PUBLIC_API_URL=http://localhost:4000`.
- Read the original-worktree priority matrix without modifying that worktree. It confirms PLT-009 is P1 and AC-08/HRO-005/NT-24 are in scope. The matrix is not present in this worktree.

### Verification in Increment 5

- API unit suite: 83 files, 1,308 tests passed.
- Full integration suite on a fresh embedded PostgreSQL directory: 24 files passed, 1,091 tests passed, 31 todo. A first two-worker run showed an unrelated Windows MFA worker exit; the complete one-worker rerun passed.
- Focused Spec 41 PostgreSQL tests and the route-isolation manifest passed during iteration; final full-suite run includes them.
- API lint and web lint passed. Prisma schema validation passed. `git diff --check` passed (Git only noted CRLF normalization for the Prisma schema).
- Root `npm run build` passed: Prisma generation, shared package type-check, Next.js 16 Turbopack production build and API TypeScript build.
- Browser inventory returned no browser sessions and `Browsers: Error: The browser access host is unavailable`. Browser verification was not performed.
- No commit was created. HEAD remains `f3b6f47`; the original Spec 40 worktree was not modified.
- The final isolated PostgreSQL data directory is `apps/api/.test-db-spec41-final-rerun`; it is separate from `.dev-db` and `.test-db`. Earlier clean isolated attempts remain in their `.test-db-spec41-*` directories; none touched the development database.

## Increment 6: job-backed commit, terminal `failed`, NT-24

- `POST /api/core-hr/imports/:id/commit` now checks state/mode/PAN permission, marks the batch `committing` (additive migration `20261201100000_import_commit_job` adds the enum value; no grant/RLS change) and enqueues `core-hr.import.commit` in the same transaction; it answers **202**. The job (`modules/core-hr/import-commit-job.ts`, registered in `jobs/handlers.ts`) runs the existing commit logic as the confirming user, in the tenant's context, in ONE transaction with an 8-minute limit (job limit 10 minutes), so all-or-nothing stays atomic and partial semantics are unchanged. Per-batch and per-employee audit rows are unchanged (actor = confirming user; audit source is now `job`).
- Retries use the queue's backoff. Spec 29 gained a small generic dead-letter hook (`onDead` on a job definition, run by the runner after it parks a job — last attempt failed, timed out, or its worker died). The import's hook marks the batch `failed` with a sanitized summary (fixed text and row numbers only; never row values, PAN or raw database messages), writes `employee.import.fail`, and raises NT-24 (in-app + email) to the uploader with a link to `/core-hr/import?batch=…`. A business refusal (a row no longer passes revalidation, the confirming user lost the permission) fails the batch at once instead of retrying. NT-24's email footer was generalised ("Open it in the portal to see the details.") since approvals and imports now raise it too.
- The import page polls `GET /imports/:id` every 2 s while `committing`, then shows results or the failure message; `?batch=` opens a batch where it stands (the NT-24 link).
- Tests: integration coverage for commit through the job, a forced database fault retried to `dead` → batch `failed`, zero employees, NT-24 in-app + email delivery to the uploader only, a business refusal failing at once without quoting the row, and cross-tenant batch ids → 404. Import commit jobs are parked in the test database like email jobs; tests run their own batch's job with `test-support/jobs.ts`.
- Not changed: a `failed` batch's staged encrypted rows are kept (the spec erases on commit/cancel only); their purge waits on the retention decision below. Upload validation is still synchronous (no validation job yet).

## Remaining P0/P1 acceptance work

- Commit lifecycle, terminal `failed` and NT-24 are done (Increment 6). Validation (upload/preview) is still synchronous rather than a job; a 5,000-row preview's duration has not been measured.
- Define an approved retention duration before scheduling purge of abandoned/failed encrypted staging. The PRD does not specify a duration and none was invented; successful commit and cancellation erase staged payloads. A cleanup schedule remains gated on the policy decision.
- Expand integration coverage for the complete partial-import workflow, stale-reference/duplicate commit races, all history event types and temporal/as-of behavior, export visibility scopes/empty directory/row cap/audit details, and identity duplicates against an existing PAN.
- Run browser acceptance for desktop, 390px, keyboard use, themes, upload/preview/confirm/results and CSV downloads when the browser access host is available.

**Status remains in progress. Spec 41 is not acceptance-complete and is not ready for Spec 42.** The PRD explicitly preserves status-change bulk operations for Spec 72 and letter generation for Phase 3; these are not removed or downgraded.

## Isolation and environment

- This worktree is separate from the original dirty Spec 40/Wave 0 worktree. Dependencies remain linked through the existing external junction; Next uses the local shared source and an explicit Turbopack root to build successfully.
- The original priority matrix was read-only; no files in the original worktree were changed.

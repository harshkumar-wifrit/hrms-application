# Bulk Import and Export (Employees, Employment History)

## Overview

The PRD's go-live path: "create organization, define entities and branches, **import employees**, assign role templates, configure policies, go live". Phase 1's completion criterion is "employees imported with history". Import must never half-commit silently, must explain every failed row, and must reconcile source against loaded data. Export is the same permission and privacy story in reverse.

**Implements:** PLT-009, AC-08, §6.1 exceptions ("a partially failed import commits nothing unless the admin chooses partial import; every skipped row is listed with a reason"), HRO-005 (preview; undo window where technically possible — see Notes), §17 high-risk area 7, PRD §13 privacy 7 (sensitive exports are permissioned, logged), NT-24, R-06 mitigation (reconciliation).
**Depends on:** 34, 35, 29

## Requirements

### Import flow (`/core-hr/import`, `employee:import`; replaces the disabled nav item)

1. **Download a template** (CSV) for *Employees* or *Employment history*; templates include header notes and allowed values (departments, designations, entities, branches, cost centres exist per tenant).
2. **Upload** (CSV, UTF-8 with or without BOM; Windows-1252 detected and converted with a warning; max 5 MB / 5,000 rows) → creates an `ImportBatch { status uploaded→validated→committed|failed|cancelled, kind, filename, counts, mode all_or_nothing|partial, uploadedBy }` and a validation job (spec 29). Rows are stored as `ImportRow { batchId, rowNumber, data Json, errors Json[], status }` (sensitive columns encrypted with spec 27, deleted after commit/cancel per retention).
3. **Validation preview** (nothing committed): totals (valid / warnings / errors), a table of every failed row with **row number, column, reason**, and a downloadable **error CSV** (original row + `error` column). Checks: required fields, types/dates, unknown department/designation/entity/branch, manager code resolved *within the file or existing employees* with cycle detection, duplicate employee codes (in file and database, case-insensitive), **duplicate identity numbers/phones/emails** (spec 34's keyed-hash rules), dates sane, history events in chronological order and not inside a locked period.
4. **Confirm.** Default mode **all-or-nothing**: a single invalid row blocks the commit. The admin may explicitly choose **partial import**: valid rows commit, every skipped row is listed with its reason and remains downloadable. Commit runs in a transaction (chunked job for large files), creating employees through the **same services** as the UI (so entity/branch rules, ID format, audit and employment events are identical). **One audit entry per batch** (`import.commit`, counts, filename hash) plus the normal per-employee `employee.create` rows marked `source = import`.
5. **Reconciliation report** after commit: rows in file vs created vs skipped, per-column null counts, and a list of employees created (code, name) — downloadable.

### Employment history import

- Columns: employee code, event type (join/transfer/promotion/confirmation/designation_change/manager_change/exit), effective date, from→to values (by name), reason. Applied through spec 35 (events + projection + reporting lines), so "employees imported *with history*" holds and as-of queries work immediately.

### Export

- `GET /api/core-hr/employees/export` honouring the viewer's scope and **field permissions** (protected columns absent unless `field:*:read` **and** `employee:export`). Exports are **logged** (`employee.export`: who, filter, row count) and large exports of sensitive fields require the explicit permission. Streamed CSV, capped; filename carries the tenant and timestamp (in tenant timezone).

### Failures

- A failed or timed-out validation/commit job retries (spec 29); after the final retry the batch is `failed`, the uploader is notified (NT-24) and the error is visible on the batch page. Nothing is committed on failure.

## Notes

- **Undo window (HRO-005):** PRD says "where technically possible". Phase 1 ships **cancel before confirm** only; undo after commit is deferred because employees may already be referenced by other records. Recorded in `decisions-made.md`.
- Imports run under `tenantPrisma` with the uploader's tenant — never a body `tenantId`.
- This spec does not import attendance, leave balances or payroll history (Phase 2/3).

## Testing

1. File with 200 valid rows → preview shows 200 valid; confirm creates 200 employees with join events and reporting lines; one `import.commit` audit row; reconciliation matches
2. File with 3 bad rows (unknown department, bad date, duplicate code) → preview lists all three with row/column/reason, error CSV downloads; all-or-nothing commits **zero**; partial mode commits the rest and lists the skipped three
3. Manager chain and cycle in the file: valid chain imports in dependency order; a cycle is rejected with the rows named
4. Duplicate PAN within the file and against an existing employee → both reported; same PAN in another tenant is fine
5. BOM, Windows-1252 and a stray blank line import correctly; a 6 MB file and a 5,001-row file are refused with a reason
6. History file puts promotion effective 1 April; as-of 31 March shows the old designation
7. Export as `hr_admin` includes permitted columns; as `manager` (no export permission) → 403; protected columns absent without the field permission; export audited
8. Failed commit leaves no rows and notifies the uploader; cross-tenant batch id → 404
9. All five states, 390px, light/dark
10. `npm run test`, `test:integration`, `lint`, `build` pass

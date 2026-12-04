# Report Library, Exports and Workforce Reports

## Overview

Phase 2's "basic reports". A small reporting layer, built once and extended per phase (§5: "ship a small reporting layer early"): reports registered in code, each stating its definition, source and last refresh, honouring the viewer's scope and field permissions, exporting exactly what is shown, with every export logged. This spec builds the framework and the workforce and operations reports; spec 68 adds the time and leave reports and scheduled delivery.

**Implements:** RPT-001 (library, filters, export; scheduled delivery in 68), RPT-003, §15 opening rules (definition, source and last refresh on screen; data scope and field permissions honoured; "exports in the same form it displays"), §15 delivery rules 2–3, RPT-A1, RPT-O1, RPT-O2 (basic: documents expiring and probations ending; returns due arrive in Phase 3), UF-K (partial), D-10, §13 privacy requirement 7 (exports logged), §14 ("report export of 10,000 rows delivered asynchronously within 30 s"; "reports eventually consistent, lag under 5 minutes, with the refresh time shown").
**Depends on:** 35, 37, 36, 46, 47, 29, 44 (D-9, D-10)

## Requirements

### Framework

- A report registry in code (like policy types): `id` (the PRD's, e.g. `RPT-A1`), title, **definition**, **data source**, calculation, filter schema (Zod, in `packages/shared`), columns (each protected column names its field group), access (the data permission and scope it needs) and refresh mode (`live`, or `materialized` with `refreshedAt`). A report missing any of these fails a unit test.
- `/reports` lists only the reports the user may run. Every report page shows its definition, source, last refresh and the **scope applied** ("Your team — 12 people").
- Rows follow the viewer's scope; protected columns are absent without the field permission (no Phase 2 report has one).
- **Export** (`report:export`): a CSV of exactly what is displayed (same filters, columns and order). Above 1,000 rows it is a job whose result is a short-lived, sign-in-only download link delivered in-app; **10,000 rows within 30 s**. Every export writes `report.export` (who, report, filters, row count).
- **Saved views:** filters saved private by default and shareable with a role (§15 delivery rule 3).

### Reports

- **RPT-A1 Headcount and workforce movement:** active employees at a date; joiners, leavers and transfers in a period, from employment events (as-of correct, spec 35). D-10: two labelled figures — including and excluding employees on notice (an accepted resignation, 47). Contractors cannot be told apart yet (no employment-type field); the definition says so.
- **RPT-O1 Pending approvals and SLA:** open requests by type and age bucket; breaches and escalations (live). HR and Manager (team).
- **RPT-O2 Compliance and document due dates (basic):** documents expiring (spec 36's list) and probations ending (46), by owner. Statutory returns due join in Phase 3.

### Permissions

- The existing `report:view` and `report:export` with their template scopes; each report also requires the reach of its data permission (A1 needs `employee:read`, O1 needs `approval:act` or HR scope, O2 needs `document:manage` or `employee:read`).

## Notes

- D-9 (minimum group size) is recorded in 44; no Phase 2 report aggregates salary, ratings or surveys, so suppression ships with the first one that does (Phase 3).
- Module: `reports`.

## Testing

1. RPT-A1 as of 31 March after a 1 April transfer shows the old department; the movement report for April lists the transfer
2. A manager sees team rows only, an HR Executive their department only; the scope label is shown
3. Every registered report declares definition, source and refresh (unit test); the page shows them
4. The export equals the screen (row count and columns); 10,000 rows delivered asynchronously in under 30 s; an audit row per export
5. A saved view is private; shared with a role it is visible to that role only
6. No `report:view` → 403; another tenant's saved view → 404
7. RPT-O1 buckets match the engine's data; RPT-O2 lists probations ending in the window
8. All five states; tables become cards at 360 px
9. `npm run test`, `test:integration`, `lint`, `build` pass

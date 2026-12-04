# Effective-Dated Organization Changes and Bulk Employment Changes

## Overview

Module K (HR operations) is scheduled for "Phase 1 to 2", and two of its P1 requirements are still incomplete. HRO-001 asks for an organization structure editor with **effective-dated changes**; spec 35 made each employee's placement effective-dated, but the structure itself (a department's name, a branch's legal entity, a deactivation) is still current-state only (`todos.md`). HRO-005 asks for bulk operations with a preview and an undo window; spec 41 built bulk import, but not bulk status changes.

**Implements:** HRO-001 (completes the Partial row), HRO-005 (bulk status change; import is spec 41; letter generation is DOC-003, Phase 3), §6.5 exception ("a transfer dated in a locked payroll period is rejected or applied from the next open period, per HR's choice" — here for attendance locks), PLT-001 (each employee belongs to exactly one legal entity at any date), `todos.md` items "a branch cannot move to another legal entity" and "deactivating a legal entity leaves its branches active".
**Depends on:** 35, 41, 56

## Requirements

### Effective-dated structure (HRO-001)

- `OrgUnitChange { unitType department | branch | cost_centre | legal_entity, unitId, change rename | move_branch_to_entity | deactivate | reactivate, from, to, effectiveDate, reason, createdBy, appliedAt? }` — never edited; applied on its date by the daily job that applies employment events (spec 35); the unit's columns are the current projection.
- The org editor (`/core-hr/org`, `org:manage`) shows the structure **as of a date** and the upcoming changes; a change's preview lists the employees it affects.
- **Moving a branch to another legal entity:** every active employee of the branch gets a `transfer` event (entity change) on the same date, in the same transaction as the change, so no one ever belongs to two entities or none. A date inside a locked attendance period is refused, or moved to the next open day — HR chooses, as in spec 35.
- **Deactivating a legal entity with active branches is refused**, listing the branches (closes the todo by choosing "refuse").
- As-of reads (spec 35, reports in 67) show the names valid on that date.

### Bulk employment changes (HRO-005)

- `/core-hr/bulk` (`employee:write`, within scope): pick employees by filter or by a CSV of codes, choose **one** change — department, branch, designation, manager or confirmation — with an effective date and a reason → **preview** per employee (from → to and warnings: locked period, manager loop, inactive target) → confirm. Events are created through spec 35's services (same rules), with an `employee.bulk_change` audit row for the batch and the usual per-employee rows.
- **Undo window** ("where technically possible"): a batch with a future effective date can be cancelled as a whole until it applies; an applied batch can be reversed within 24 hours by corrective events marked as the reversal of that batch — refused, with the reason, if any of its employees has a later event or the date is now locked. Logged in `decisions-made.md`.
- Employee status changes beyond confirmation (bulk exit, bulk deactivation) are not offered: exits go through spec 47 or HR's single-employee path.

## Notes

- Module: `core_hr`.

## Testing

1. Rename a department effective 1 Jan: RPT-A1 as of 31 Dec shows the old name, from 1 Jan the new one
2. Move the Pune branch to entity B from 1 Dec: its 25 active employees get transfer events in the same transaction; as of 30 Nov they are in entity A; a date in a locked period is refused or moved by HR's choice
3. Deactivating an entity with active branches → refused listing them
4. Bulk transfer of 30 employees: the preview lists the warnings; confirm creates 30 events and one batch audit row
5. Undo: a future-dated batch cancelled before its date applies nothing; an applied batch reversed within 24 h writes reversal events; with a later event for one employee → refused with the reason
6. HR Executive can bulk-change only employees in their department; another tenant's ids → 404
7. All five states, 390px, keyboard
8. `npm run test`, `test:integration`, `lint`, `build` pass

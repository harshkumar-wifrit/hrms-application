# Employment History and Reporting Lines (Effective-Dated)

## Overview

"Every change that affects pay or reporting is effective-dated and never overwrites history." Today an employee's department, designation, manager, legal entity and branch are plain columns that are overwritten. This spec adds the employment event log and effective-dated reporting lines, makes the columns a *current projection*, and answers "who/what was this on that date".

**Implements:** EMP-002, EMP-007 (single primary manager + optional dotted line), §7 rule 3 (manager access follows the **live** hierarchy), §11 constraints (reporting lines cannot overlap; one primary line active), §6.5 acceptance ("a promotion effective 1 April: a March report shows the old designation"), §6.5 exception (transfer inside a locked payroll period), OBJ-1.
**Depends on:** 33, 34, 29

## Requirements

### Schema (migration `employment_history`)

- `EmploymentEvent { id, tenantId, employeeId, type join|transfer|promotion|confirmation|designation_change|manager_change|exit|rejoin, effectiveDate Date, changes Json ({field:{from,to}}), reason?, createdBy, createdAt, appliedAt? }` indexed `(tenantId, employeeId, effectiveDate)`.
- `ReportingLine { id, tenantId, employeeId, managerEmployeeId, kind primary|dotted, effectiveFrom Date, effectiveTo Date? }`. Constraints in raw SQL: no two **primary** lines for one employee overlap in time (`EXCLUDE USING gist` on a date range; needs `btree_gist`), a manager cannot be the employee, and no reporting loop at any date (reuse spec 12's cycle check, now date-aware).
- **Backfill:** one `join` event at `joinedAt` and one primary line from today's `managerId` per employee; exited employees get an `exit` event only if a date is known (it is not: leave them without rather than invent one).
- `Employee.departmentId/designationId/managerId/legalEntityId/branchId` remain, as the **current projection** kept in sync by the service. Nothing writes them directly any more.

### Behaviour

- **Changing job details = creating an event with an effective date.** The Edit sheet's job fields (spec 12) move to "Change job details": choose what changes, effective date, reason. Past-dated and today's events apply immediately; **future-dated events apply on their date** through a daily job (spec 29, idempotent) that updates the projection and writes the audit row.
- `employeeAsOf(employeeId, date)` and `listEmployeesAsOf(filters, date)` return the department, designation, manager, entity and branch in force that day — used by reports from now on (a promotion on 1 April shows the old designation for March).
- **Locked periods:** an event dated inside a locked period (`isDateLocked`, spec 33) is refused with the period named, *or* applied from the next open date if HR chooses "apply from next open period" (PRD: "per HR's choice") — a checkbox with the choice audited.
- Manager scope (`team`) is resolved from `ReportingLine` **as of today**, with no cached lists; a manager change is visible to the old and new manager on the next request. **Dotted-line managers grant no data access by default** (they are for display/feedback); *confirm with Aditya*.
- Corrections to history are new events with a reason; events are never edited or deleted (audited append-only in practice; no update/delete route exists).
- `exit` events do not delete anything: `status = exited`, the record is retained (PRD). Spec 14's open todo on disabling the login at exit stays a separate decision.

### UI

- Job tab gains a **History** timeline (type, effective date, what changed, who, reason) and "Change job details" / "Add dotted-line manager" actions (`employee:write`).
- Org-wide employees list stays "today"; a date picker "as of" is added to the directory as a read-only view.

## Notes

- Lifecycle states beyond active/exited (probation, on notice — UF-E, P2) are **not** added here; `confirmation` is just an event type.
- Reporting-line gaps are allowed (no manager for a period) but flagged in the future data-quality report.
- Every event write is one transaction: event + projection + reporting line + audit.

## Testing

1. Backfill creates exactly one join event and one primary line per employee and changes no visible data
2. Promotion effective 1 April: as-of 31 March → old designation, as-of 1 April → new (spec acceptance)
3. Future-dated event leaves the projection unchanged until the job runs on its date; running the job twice applies it once
4. Overlapping primary lines and loops are rejected by the database
5. Event inside a `PeriodLock` → refused naming the period; with "apply from next open period" → applied from the first open date
6. Manager change: old manager loses, new manager gains scope on the next request
7. Dotted line does not widen visibility
8. No route can update or delete an event; correcting creates a new one
9. Cross-tenant ids → 404; audit row per change, rollback leaves neither
10. `npm run test`, `test:integration`, `lint`, `build` pass

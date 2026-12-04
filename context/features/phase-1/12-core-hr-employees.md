# Core HR — Employees List

## Overview

The employee directory: a server-paginated, filterable table with add and edit forms. This is the record every other module hangs off — attendance maps to it, leave belongs to it, users link to it.

**Depends on:** 11

## Requirements

### Page (`/(dashboard)/core-hr/employees`)

Reference: `ui-prototype/core-hr-employees.html`

- TanStack DataTable: employee code, name, department, designation, reporting manager, joined date, status
- **Server-side** pagination, sorting and filtering, driven by `searchParams` so the URL is shareable
- Search across name, code and email
- Filters: department, designation, status
- Row click → employee detail (spec 13)

### Add / Edit form

Long form → **Sheet** from the right (not a Dialog). Zod-validated on both client and server.

Fields: `code` · `name` · `email` · `phone` · `joinedAt` · `department` · `designation` · `reportingManager` · `status`

- `code` unique within the tenant — surface a clear field error, never a raw constraint error
- Reporting manager is a searchable select of employees in the same tenant
- An employee cannot be their own manager, and manager chains must not form a cycle

### Role behaviour

| Role | Sees | Can |
|---|---|---|
| `tenant_admin`, `hr` | All employees | Add, edit |
| `manager` | **Only direct + indirect reports** | Read only — no add, edit, import or export buttons |
| `employee` | — | No access to this screen |

Manager scoping is enforced by `withTenant`'s `team` scope from spec 05, not by client-side filtering.

### Auditing

`employee.create` and `employee.update` with field diffs.

## Notes

### Bulk import is not in this spec

The import wizard (`core-hr-import.html`) is deferred. Leave its nav item disabled.

### Documents tab is not in this spec

S3 document upload appears on the detail page and is deferred to a later increment. Do not build file upload here.

### Deletion

There is no delete. An employee who leaves is set to `exited` — their attendance history must survive.

## Testing

1. As `hr` → full list with working pagination, sort and filters
2. Change a filter → URL updates; copy the URL into a new tab → same filtered view
3. Confirm pagination is server-side — page 2 issues a request, it isn't slicing a full client-side array
4. Add an employee → appears in the list, toast shown, audit row written
5. Duplicate `code` within the tenant → field error, nothing created
6. Same `code` in a different tenant → allowed
7. Edit an employee → diff-only audit row
8. Try to set an employee as their own manager → rejected
9. Create a manager cycle (A→B→A) → rejected
10. As `manager` → list shows only their reports; no Add/Edit buttons; a direct API call to edit → 403
11. As `manager`, request a non-report employee by id → **404**
12. Disable `core_hr` → module-locked state
13. `npm run build` passes

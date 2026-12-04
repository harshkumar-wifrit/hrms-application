# Core HR — Departments & Designations

## Overview

Two small master lists that everything else references: departments and designations. Built before employees because employee records depend on them.

**Depends on:** 08

## Requirements

### Page (`/(dashboard)/core-hr/org`)

Reference: `ui-prototype/core-hr-org.html` — two cards side by side, one list each.

- Each list: name, employee count using it, edit and delete actions
- Inline "Add" dialog per list (short form → Dialog, not Sheet)
- Edit renames in place
- Sorted alphabetically

### Delete protection

A row in use **cannot** be deleted:

- Show the count of employees referencing it
- Disable the delete button with a tooltip explaining why
- Enforce on the server too — a direct API call must fail, not just the UI being disabled

### Validation

- Name required, trimmed, unique **within the tenant** (`@@unique([tenantId, name])`)
- Duplicate name → clear field error, not a database stack trace

### Access

- Module: `core_hr`
- Roles: `tenant_admin`, `hr` (matching the prototype's `NAV`)
- `manager` and `employee` have no access to this screen

### Auditing

Create, rename and delete each write `audit_logs`: `department.create`, `designation.update`, etc.

## Notes

### Why this comes first in Core HR

The employee form (spec 12) has department and designation dropdowns. Building those lists first means the employee form has real data to bind to from day one.

### Keep it simple

This is deliberately a plain master-data screen. No hierarchy, no parent departments, no codes. If those are needed later they are a separate spec.

## Testing

1. As `hr`, open the page → both lists render with seeded data and correct counts
2. Add a department → appears immediately, toast shown
3. Add a duplicate name → field error, nothing created
4. Rename a department → employees referencing it still resolve correctly
5. Try to delete a department with employees → button disabled, tooltip explains
6. Call the delete API directly for that same department → **server rejects it**
7. Delete an unused department → succeeds
8. Each of the above wrote the expected `audit_logs` row
9. As `manager` → no menu item, and direct URL returns 403
10. Disable `core_hr` for the tenant → module-locked state renders
11. Empty, loading and error states render correctly
12. `npm run build` passes

# Fix — Database-level delete protection for departments & designations

## Overview

Spec 11 stops a department or designation from being deleted while employees use it, but only in application code (`deleteOrg` counts employees, then deletes). The database itself is set to `ON DELETE SET NULL`, so if an employee is assigned to the row between the count and the delete, Postgres silently clears that employee's `departmentId`/`designationId` instead of refusing. Nothing triggers this today (no code assigns departments yet), but spec 12 will, so the guarantee must live in the database before then.

**Depends on:** 11 (before 12)

## Problem

`Employee.departmentId` and `Employee.designationId` are optional, so Prisma generated these foreign keys with its default for optional relations:

```sql
ON DELETE SET NULL   -- prisma/migrations/20260929102451_init/migration.sql, lines 388 and 391
```

`deleteOrg` in `apps/api/src/modules/core-hr/org-service.ts` is check-then-act inside a default (`READ COMMITTED`) transaction:

1. Read the row with its employee count
2. If count > 0 → `409 CONFLICT`
3. Otherwise delete

A concurrent transaction can commit an employee assignment between steps 1 and 3. The delete then succeeds and Postgres nulls the new employee's reference with no error and no audit row.

## Requirements

### Schema

- Add `onDelete: Restrict` to the `department` relation and to the `designation` relation on `Employee`
- Leave `Employee.manager` (`managerId`) unchanged — employees are never deleted, so it is not affected
- New migration via `prisma migrate dev` (never `db push`). The migration only alters the two foreign keys from `SET NULL` to `RESTRICT`; no data changes
- Update the schema comment on `Department` ("Cannot be deleted while employees reference the row") if it no longer matches

### API (`deleteOrg`)

- Keep the existing employee-count check — it produces the friendly message with the count ("used by N employees")
- Additionally catch the foreign-key violation raised by Postgres when the row is referenced after the check passed (Prisma `P2003`; confirm the exact error code and shape under the `@prisma/adapter-pg` driver adapter, don't assume) and turn it into the same `409 CONFLICT` as the count check
- Message for the race case must not claim a count it doesn't have (e.g. "This department is in use by employees and can't be deleted")
- Error handling stays inside the existing structure: same `AppError(409, "CONFLICT", …)`, no new error code, no new response shape
- No change to create, rename, list, or the audit rows they write. A failed delete (either path) writes no audit row — the audit insert and delete share one transaction

### UI

- No change. The delete button is already disabled with a tooltip when the count is above zero, and the existing non-field-error path (toast) already handles a `409`

## Notes

### Why this is a database fix and not a lock or retry

A row lock (`SELECT … FOR UPDATE`) or `SERIALIZABLE` isolation would also close the race, but every future code path that assigns a department would have to remember to use it. A foreign-key `RESTRICT` is enforced by Postgres for every writer, including ones written later or run by hand. `AttendanceDay.employeeId` and `DeviceUserMap.employeeId` already use `ON DELETE RESTRICT` in this schema, so this follows existing precedent.

### Both orderings are covered

- Delete commits first, then an employee insert/update points at the deleted row → rejected by the foreign key (it already is today)
- Employee assignment commits first, then the delete runs → rejected by `RESTRICT` (new)

### Out of scope

- Soft delete / archiving departments
- Any change to employee create/update (spec 12)
- Any change to `managerId` behaviour

### Housekeeping

- `context/decisions-made.md` spec 11 decision #7 says the in-use check is the *only* protection and flags the race for spec 12. Update it (or add an entry above it) to say the database now enforces this
- `deleteOrg`'s doc comment claims the same; update it
- No `todos.md` entry exists for this race; nothing to remove there

## Testing

1. Existing org-service tests still pass (count check → `409`, unused row → deleted, cross-tenant id → `404`)
2. New unit test: a foreign-key violation thrown from the delete is returned as the same `409 CONFLICT` (not a `500`), and no audit row is written
3. `prisma migrate dev` produces a migration that only changes the two foreign keys; `prisma migrate status` reports in sync
4. Live, directly against the database: with an employee assigned to a department, run `DELETE FROM "Department" WHERE id = …` → Postgres rejects it, and the employee's `departmentId` is unchanged (not `NULL`). Repeat for designation
5. Live race: assign an employee to a department in one transaction, delete the department in a second that already passed its count check (forced, e.g. by pausing between check and delete) → delete is rejected, API returns `409`, employee keeps their department
6. Live API: delete a department with employees → `409` with the count message; delete an unused one → succeeds with its `department.delete` audit row
7. Confirm the exact Prisma error code/shape for the foreign-key violation under the driver adapter and that the code handles it
8. `npm run build`, `npm run test`, `npm run lint` pass for all workspaces

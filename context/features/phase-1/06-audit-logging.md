# Audit Logging

## Overview

A single helper that every audited mutation calls, writing to `AuditLog` inside the same transaction as the change itself. Built before the first audited feature so the pattern is established from the start, not retrofitted.

**Depends on:** 05

## Requirements

### `writeAudit()` helper

Signature roughly:

```ts
writeAudit(tx, {
  tenantId,        // null for platform-scope actions
  actorUserId,
  action,          // "leave.approve"
  recordType,      // "LeaveRequest"
  recordId,
  diff,            // { field: { from, to } }
})
```

- Takes the **transaction client**, not the global Prisma client — this is what guarantees the audit entry and the change commit or roll back together
- Calling it outside a transaction should be a type error or a runtime throw

### Action naming

`noun.verb`, lowercase, dot-separated. Established names from the prototype:

`leave.approve` · `attendance.correct` · `device_map.create` · `shift.update` · `tenant_module.toggle` · `employee.create` · `employee.update` · `user.invite` · `invoice.status_change`

### Diff capture

Store only changed fields, as `{ from, to }`. Never store password hashes, tokens or full record dumps.

### Platform vs tenant scope

`tenantId` is null for platform actions (registering a device, changing an invoice status). Tenant-scoped reads must never return platform audit rows, and vice versa.

### Query helper

A paginated reader for the audit views built later (spec 14 tenant-side, platform console): filter by date range, actor, action, record.

## Notes

### Why the transaction matters

If the audit write is a separate call, any failure between the change and the log leaves a mutation with no record — exactly the situation audit logging exists to prevent. One transaction, or it doesn't count. (Guardrail 10.)

### Not a general activity feed

This is a compliance record of *who changed what*. Reads, logins and page views do not belong here.

### Retention

Out of scope for Increment 1. Note it as a future decision — audit rows grow forever otherwise.

## Testing

1. Perform an audited change → exactly one `AuditLog` row with correct actor, action, record and diff
2. Force the mutation to fail mid-transaction → **no** audit row is left behind
3. Force the audit write to fail → the mutation rolls back too
4. Diff contains only changed fields, with `from` and `to`
5. Confirm no sensitive values (password hash, token) appear in any diff
6. A platform action writes `tenantId: null`; a tenant action writes its tenant
7. As Tenant A, query audit logs → no Tenant B rows, no platform rows
8. `npm run test` passes, `npm run build` passes

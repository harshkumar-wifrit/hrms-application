# Audit Log v2 — Source IP, Sensitive Reads, Immutability, Export

## Overview

Spec 06's audit log records who/what/when and the diff. The PRD adds the source IP, logging of sensitive reads, database-level immutability, a read-only Auditor, and export. This spec upgrades the log without changing how callers use `writeAudit()`.

**Implements:** PLT-006, AC-02, PRD §7 ("audit log readable by Super Admin, Organization Admin and Auditor, editable by no role"), §13 "Audit logging", §13 privacy 7 (exports are logged), principle 4 (auditability).
**Depends on:** 25, 27

## Requirements

### Schema (migration `audit_v2`)

- `AuditLog`: add `ip String?`, `userAgent String?`, `source` enum `web | api | job | device | system`, `correlationId String?`. Existing rows keep nulls. (`reason String?` already exists: spec 26 added it for role administration, and `writeAudit()` already takes a `reason`. Use it for the other audited changes here; do not add the column again.)
- Index `(tenantId, recordType, recordId, createdAt)` and `(tenantId, actorUserId, createdAt)` (PRD: audit events by object and by actor).

### Request context

- The AsyncLocalStorage context from spec 05 grows to a request context `{ tenantId?, userId?, ip, userAgent, correlationId, source }` set by middleware for every request (honouring `trust proxy` configuration so `ip` is the client's, not the proxy's — verify behind Railway/Render before relying on it).
- `writeAudit()` reads it automatically; callers do not pass IP. Jobs set `source: "job"`; the device receiver `source: "device"`.
- A response header `X-Correlation-Id` is added, and error responses include it (PRD API principle 7).

### Immutability

- `REVOKE UPDATE, DELETE, TRUNCATE ON "AuditLog"` from `hrms_app` and `hrms_platform` (spec 23) **plus** a trigger that raises on `UPDATE`/`DELETE` for any role except the owner, as a backstop. Same treatment for `PunchLog` (the CLAUDE.md "append-only" rule moves from convention to database).
- Test: even raw SQL as the app role cannot change or remove a row.

### Sensitive reads

- Spec 27's `recordSensitiveRead` now writes `sensitive.read` rows. Throttled to one row per (actor, record, group) per 10 minutes so a list view does not write thousands of rows; the throttle key is stored so the guarantee is testable.
- `sensitive.denied` (spec 27) and `auth.*` events (spec 31/32 emit them: `auth.login`, `auth.login_failed`, `auth.lockout`, `session.revoke`, `mfa.*`) are accepted action names with a documented schema.

### Viewing and export

- New permissions `audit:read` (`super_admin`, `organization_admin`, `auditor`: all) and `audit:export`. The Settings → Audit tab (spec 14) moves from `settings:manage` to `audit:read`; the **Auditor role reaches it read-only** and sees nothing else.
- Filters gain record type/id, source and IP. "Record" resolution (todos item 19) is extended for every model added since (legal entity, branch, role, document …) through one registry, `describeRecord(type)`.
- **Export:** CSV of the current filter, capped (e.g. 50,000 rows), streamed, itself audited (`audit.export`, who/filter/row count). Protected-field values never appear (spec 27 rule).
- Audit access **cannot be delegated** (PRD §7 rule 4) — enforced in spec 38's delegation rules; add the permission to a `NON_DELEGABLE` list here.

## Notes

- A tamper-evident hash chain is a possible later hardening; the PRD does not ask for it, so it is out of scope.
- Retention of audit rows follows the counsel-confirmed table (D-6, Phase 3); nothing is deleted now.

## Testing

1. A mutation made through the API stores the caller's IP, user agent, correlation id and `source = web`; a job-made change `source = job`
2. Raw `UPDATE`/`DELETE`/`TRUNCATE` on `AuditLog` and `PunchLog` as `hrms_app` fails; as the owner the trigger still blocks row `UPDATE`/`DELETE`
3. Reading a protected value unmasked writes one `sensitive.read`; ten more within 10 minutes write none
4. A 403 on a protected endpoint writes `sensitive.denied`
5. Auditor can open the audit tab and filter/export, and gets 403 on every other tenant route
6. An export is itself audited and contains no protected values; a request over the cap is refused with a message
7. `X-Correlation-Id` is present on success and error responses
8. Tenant B's rows never appear in A's list or export; platform rows (null tenant) never appear for tenants
9. `npm run test`, `test:integration`, `lint`, `build` pass; `prisma migrate status` clean

# Policy Configuration Framework — Versioned, Effective-Dated

## Overview

"Configure, don't hardcode" is the PRD's first principle and objective OBJ-2. Attendance, leave, approval and payroll rules will all be admin-editable data that never rewrites history. This spec builds the one framework they all use: policy types registered in code, versions stored as data with an effective date, resolution "as of" a date, and a hard rule that a change never alters a closed period. Its first real policy is the employee ID format.

**Implements:** PLT-007, HRO-002 (screens with version history and preview), AC-03, §6.1 acceptance ("a policy change effective 1 November … October payroll uses the previous version"), PRD §13 "Country-specific compliance design" (rule-set pattern).
**Depends on:** 24

## Requirements

### Schema (migration `policy_versions`)

- `PolicyVersion { id, tenantId, policyType, scopeType none|entity|branch|group, scopeId?, version Int, effectiveFrom Date, effectiveTo Date?, config Json, status draft|active|superseded, changeReason, createdBy, approvedBy?, createdAt }` unique `(tenantId, policyType, scopeType, scopeId, version)`; **no overlapping ranges** per `(tenantId, policyType, scope)` (exclusion constraint, raw SQL in the migration).
- `PeriodLock { id, tenantId, legalEntityId?, kind attendance|payroll, periodStart Date, periodEnd Date, lockedBy, lockedAt, reopenedAt?, reopenReason? }` — created now so the rule is testable; attendance (Phase 2) and payroll (Phase 3) write to it.
- RLS + scoping on both.

### Registry

- `registerPolicyType({ type, label, scopes, schema (Zod), defaults, describe })` in code. Types add themselves from their own specs. A type with no stored version resolves to its `defaults`.
- **Phase 1 registers exactly one real type: `employee_id_format`** (`{ prefix, separator, padLength, startAt }`), consumed by spec 34 to generate employee codes. No placeholder types.

### Rules

- A version is **never edited in place**: changing a policy creates the next version with a new `effectiveFrom`; the previous version's `effectiveTo` is set to the day before, in one transaction with an audit row (`policy.publish`, old/new config).
- `resolvePolicy(tenantId, type, scope, onDate)` returns the version in force on that date (most specific scope wins: group → branch → entity → none). Calculations must always pass the date they compute **for**, never `now` (AC-03).
- **Closed periods are immutable:** publishing a version whose `effectiveFrom` falls inside, or whose change would affect, a `PeriodLock`ed period for the scope is refused with the period named. Backdating before the last lock is refused. `isDateLocked(tenantId, entityId, kind, date)` is the shared helper.
- Drafts can be edited and discarded; only `active` ones are authoritative. Publishing a future-dated version leaves the current one in force until the date (resolved by date, no cron needed).

### API / UI (`/settings/policies`, `policy:configure`, `super_admin`/`hr_admin`)

- List policy types with the version in force; per type a **version timeline** (effective ranges, who, why), "New version" form generated from the type's Zod schema with a **required change reason**, a read-only **preview** showing the diff against the version in force and the dates affected (full impact simulation is a Phase 2 feature, UF-L).
- Same dialogs/states conventions as other settings tabs; mobile friendly.

## Notes

- Keep the config schemas strict (`z.strictObject`) so a stored version always parses; `config` carries a `schemaVersion` so a type can migrate old versions.
- This is not a generic key-value store: a policy type must have a typed schema and an owner spec.
- Holiday calendars (LVE-007) and shifts are *data* with their own tables later, not policy versions.

## Testing

1. Publish v2 effective 1 Nov; resolve for 31 Oct → v1, for 1 Nov → v2 (AC-03)
2. Two overlapping versions for the same scope → rejected by the database
3. Add a `PeriodLock` covering October; publishing a version effective in October → refused naming the period; effective 1 Nov → accepted
4. Editing an active version in place is impossible through the API; discarding a draft works
5. Most-specific scope wins (branch over entity over tenant-wide)
6. A type with no stored version resolves to defaults; invalid config rejected with Zod messages
7. `policy.publish` audit row has old/new config and the reason; failure rolls both back
8. Tenant B cannot read or publish A's policies; `hr`/`manager`/`employee` permissions as designed
9. Preview diff is correct and changes nothing; all five states; 390px
10. `npm run test`, `test:integration`, `lint`, `build` pass

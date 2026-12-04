# Field-Level Protection and Encryption

## Overview

Salary, bank, identity numbers, medical and disciplinary notes need their own permission, must be encrypted at rest, and must be **absent** (not hidden) from responses for anyone without it. This spec builds the mechanism once; the employee record (spec 34), documents (spec 36) and later payroll use it. No new HR screens here.

**Implements:** PLT-005, PRD §7 rule 1, §11 "Sensitive fields and handling", §13 encryption at rest / API security / secrets, AC-01, AC-02 (hook), PLT acceptance "a user without the payroll permission calling a salary endpoint gets 403 and an audit entry exists".
**Depends on:** 25

## Requirements

### Field permissions

- Field groups: `salary`, `bank`, `statutory_id`, `medical`, `disciplinary`. Keys `field:<group>:read` and `field:<group>:write`, held by roles via grants (spec 25). A general profile permission never includes them.
- **Grantable on request** (PRD matrix `g`): `FieldGrant { tenantId, userId, group, reason, grantedBy, expiresAt? }`. A `hr_admin`/`super_admin` grants with a **required reason**, audited; effective access = role grants ∪ unexpired field grants.
- Default holders follow PRD §7: `payroll_admin` (limited salary/bank), `hr_admin` (`g`), `auditor` (masked unless granted), `super_admin`/`organization_admin` (`g`). Encoded in `role-templates.ts`.

### Response shaping — absent, not hidden

- `shapeFields(entity, groups, access)` in `apps/api/src/lib/field-protection.ts` is the **only** way routes return an entity containing protected fields. Without the permission the key is **omitted** (AC-01: "contains none of it"), and masked where the PRD says masked: bank → last four digits, identifiers → last four, only for roles with the *masked* variant (auditor).
- A unit test walks every response type that declares protected fields and fails if one can be returned unshaped.
- Routes that return a protected field to someone without the permission respond **403** and write a `sensitive.denied` audit row (actor, route, field group) — the PRD acceptance for salary endpoints.

### Encryption

- AES-256-GCM, envelope style: `encryptField(plaintext, ctx)` → `{ v: keyVersion, iv, ct, tag }` stored as `Bytes`/JSON. The context (table, column, tenantId) is bound as AAD so a ciphertext cannot be copied between rows or tenants.
- Keys come from a `KeyProvider` interface: `EnvKeyProvider` for dev/test (`FIELD_ENCRYPTION_KEYS` = `v1:<base64>,…`), a KMS-backed provider is written when hosting is chosen (PRD "managed key service" — **open: depends on the India-residency decision Q-8**). Key rotation: new writes use the newest version; reads accept any; a `reencryptFields` job (spec 29) upgrades old rows.
- **Keyed hash** for duplicate detection: `HMAC-SHA256(hashKey, normalise(value))` with a separate key (`FIELD_HASH_KEY`), stored beside the ciphertext; used by spec 34's unique index. Never the plain digest.
- **Never logged:** logger redaction for these field names, `writeAudit` refuses to accept them in a diff (it stores `"[protected]"` plus a changed flag). Tests prove both.

### Sensitive-read hook

- `recordSensitiveRead({ actor, tenantId, group, recordType, recordId })` is called whenever a protected value is returned unmasked. Spec 28 stores it; here it is a typed no-op seam with a test that routes call it.

## Notes

- Nothing sensitive exists on `Employee` today, so this ships with test fixtures and a tiny internal fixture model; spec 34 is its first real user. Do not invent HR fields here.
- Aadhaar is **not collected** (PRD: "only where legally required; legal review before storing"). The field group list has no Aadhaar entry on purpose.
- Encrypted columns cannot be searched or sorted; that is why duplicate detection uses the keyed hash.

## Testing

1. Round-trip encrypt/decrypt; a flipped byte fails authentication; the same plaintext encrypts differently each time
2. A ciphertext copied to another row/tenant fails (AAD mismatch)
3. Rotate: write with v2, read a v1 row, run the re-encrypt job, all readable
4. Keyed hash is deterministic per key, differs per key, and is not the SHA-256 of the value
5. A user without `field:bank:read` gets a response with the key **absent** (assert `"bank" in body === false`)
6. Calling a protected endpoint without permission → 403 + `sensitive.denied` audit row
7. Masked variant shows last four only
8. Attempting to put a protected field in an audit diff stores no plaintext; log output contains no plaintext (spy on the logger)
9. Field grant with reason works, expires, and is audited; self-grant refused
10. `npm run test`, `test:integration`, `lint`, `build` pass

# Employee Record v2 — Personal, Statutory, Bank, Dependents, Duplicate Detection

## Overview

Spec 12/13's employee holds name, email, phone, join date, department, designation and manager. The PRD's single employee record also has personal, contact, education, statutory and bank sections, emergency contacts and dependents, a configurable ID format and duplicate detection. Sensitive parts use spec 27 so they are encrypted and absent for roles without the field permission.

**Implements:** EMP-001, EMP-003 (field visibility by role), EMP-005, EMP-006, PRD §11 sensitive-field handling, §6.5 exceptions (duplicate warning), SSP acceptance ("a manager without salary permission sees the salary and bank sections **absent**, not hidden by styling"), OBJ-1 (enter data once).
**Depends on:** 24, 27, 33

## Requirements

### Schema (migration `employee_record_v2`)

- `Employee`: `dateOfBirth?`, `gender?`, `personalEmail?`, `currentAddress Json?`, `permanentAddress Json?`, `maritalStatus?`, `nationality?`. Address is a structured object (line1, line2, city, state, postal code, country), not free text (state matters for professional tax later).
- `EmployeeEducation { id, tenantId, employeeId, level, institution, field?, yearFrom?, yearTo?, grade? }`.
- `BankAccount { id, tenantId, employeeId, accountNumber (encrypted), accountLast4, ifsc (encrypted), bankName, holderName, isPrimary, status active|pending|replaced, effectiveFrom }` — only **last four** are ever shown outside `field:bank:read`.
- `StatutoryIdentifier { id, tenantId, employeeId, type PAN|UAN|PASSPORT, value (encrypted), valueHash (keyed HMAC, spec 27), last4, expiresOn? }` with a **unique index on `(tenantId, type, valueHash)`** (PRD constraint). Aadhaar is not collected (legal review pending).
- `DependentContact { id, tenantId, employeeId, kind emergency|dependent, name, relationship, phone?, dateOfBirth?, isMedicalRelevant? }` — dependents are `field:medical` protected, emergency contacts are not.
- All new tables: `tenantId`, RLS, scoping extension, audit on every write (`bank_account.*`, `statutory_id.*` with `[protected]` diffs).

### Employee ID format `[Config]`

- `Employee.code` is generated from the `employee_id_format` policy (spec 33): `ACM-0142` style. Uniqueness within the tenant stays (case-insensitive). HR may enter a manual code only if the tenant has no format policy or has allowed manual codes. A per-tenant counter row is incremented in the same transaction (no gaps guaranteed, no duplicates).

### Duplicate detection (EMP-006)

- On create/edit, the server checks **identity numbers** (hash), **phone** and **personal/work email**. A match on an identity number is a **hard stop** (the unique index) with a friendly masked message identifying the existing employee ("matches ACM-0087, P\*\*\*\* Sharma — open that record or correct the number"). Phone/email matches are a **warning**: the request returns `409 DUPLICATE_SUSPECTED` with masked matches, and succeeds when resubmitted with `acknowledgeDuplicate: true` and a reason (audited).

### Visibility

- Directory (`employee:read`) returns only the profile fields the viewer's role holds; **bank and statutory sections are absent** unless `field:bank:read` / `field:statutory_id:read`; masked for the auditor. Managers (team scope) see directory fields only (PRD: "without seeing salary or ID numbers").
- An employee reads their own profile including their masked bank details; they can **view** everything of theirs and edit through approval (spec 40).
- Unmasked reads write `sensitive.read` (spec 28).

### UI (employee detail, spec 13)

- Tabs become Overview (personal + contact), Job, **Statutory & Bank** (rendered only for permitted users — the tab itself is not sent), **Family** (emergency + dependents), Education, Documents (spec 36), Audit. The Edit sheet from spec 12 is split per section so a long form never exceeds the mobile screen; each section saves independently with its own audit row.
- Forms show required/optional markers (privacy: collect only what is needed) and field-level errors from the server (`field`).

## Notes

- Existing employees get nulls; completeness is reported by the data-quality score later (RPT-O6, P2). Nothing is back-filled.
- The employee ID counter and format are the only new write path through spec 33 in Phase 1.
- Exports and bulk import (spec 41) honour the same field permissions.

## Testing

1. Create with all sections; reading as `hr_admin` shows decrypted values; as `manager` the sections are absent from the JSON; as `auditor` masked to last four
2. Same PAN on two employees → second rejected by the unique hash index with a masked, friendly message; the same PAN in another tenant is allowed
3. Same phone → `DUPLICATE_SUSPECTED`; resubmit with acknowledgement + reason → saved and audited
4. Generated codes follow the policy; two concurrent creates never collide
5. Raw database check: bank/identifier columns contain ciphertext; plain values appear in no log or audit diff
6. Employee reads own record with masked bank; cannot read a colleague's (404)
7. Section saves are independent; a no-op writes no audit row
8. Cross-tenant ids → 404; body `tenantId` ignored
9. 390px layout of every tab; Statutory & Bank tab absent for managers in the HTML itself
10. `npm run test`, `test:integration`, `lint`, `build` pass

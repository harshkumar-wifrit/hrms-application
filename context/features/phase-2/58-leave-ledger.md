# Leave Ledger, Balances, Adjustments and Opening Balances

## Overview

PRD §11: "Leave balances are not stored: the balance is the sum of that employee's leave ledger entries", and every posting "carries an idempotency key so a retried job cannot post twice". This spec builds that ledger — append-only like the audit log — the balance views employees see, HR's adjustments with a logged reason, and the import of opening balances that a pilot needs to go live without its spreadsheet. The property tests the PRD asks for (§17 area 2) live here.

**Implements:** LVE-005, §11 (balances not stored; ledger idempotency; index by employee, type and date), §6.7 business rules ("all balance changes post to a ledger; balances are always computed from the ledger"), §6.7 permissions ("HR adjusts balances with a reason that is logged"), §6.1 user story (auditor sees who changed any leave balance), AC-02 (leave balance changes), §12 principle 3, §14 consistency (ACID with idempotency keys), §17 high-risk area 2.
**Depends on:** 57, 41, 28

## Requirements

### Ledger

- `LeaveLedgerEntry { employeeId, leaveTypeId, leaveYear, effectiveDate, amount Decimal(7,2) (+credit / −debit, in the type's unit), kind opening | accrual | grant | debit | reversal | adjustment | carry_forward | expiry | lapse | encashment_due | policy_adjustment, reason, sourceType, sourceId, idempotencyKey (unique per tenant), policyVersionId?, createdBy, createdAt }`.
- **Append-only**: no UPDATE or DELETE grant for either runtime role and a trigger refusing row changes, as for `AuditLog`. A mistake is corrected by a `reversal` entry.
- Index on employee, leave type and effective date (§11). RLS like every tenant table.
- The placeholder `LeaveBalance` table (never used) is dropped; check no code references it first.

### Balance

- `balanceOf(employeeId, leaveTypeId, asOf)` = the sum of entries. The API returns, per type: opening, credited, taken, adjusted, **reserved** (pending requests from 60, not in the ledger), **available** (balance − reserved + overdraft allowance) and expiring (59).
- `/ess/leave`: balance chips per type → the **ledger list**: every credit and debit with date, kind, reason and a link to its source (LVE-005).

### Manual adjustment

- `leave:adjust`: credit or debit with a **required reason** and a client idempotency key; an `adjustment` entry and a `leave.adjust` audit row with the balance before and after, in one transaction. A debit past the overdraft allowance is refused.

### Opening balances (going live without the spreadsheet)

- Spec 41's import flow with a new kind `leave_opening_balance` (employee code, leave type code, balance, as-of date): preview with row errors, all-or-nothing by default, partial on request; each row posts one `opening` entry with the key `import:{batchId}:{row}`; reconciliation report. Re-importing the same batch posts nothing twice.

### Property tests (§17 area 2)

- `fast-check` (pinned devDependency): for random sequences of postings, retries and reversals, the balance always equals the sum of entries; a retried posting with the same key never changes the balance; a reversal restores the previous balance.

### Permissions (templates + back-fill)

- `leave:read` (PRD §7 "V") — super_admin, organization_admin, hr_admin, auditor (all); hr_executive, department_head (department); manager, team_lead (team); `SELF_SERVICE` (self).
- `leave:adjust` (PRD §7 "E") — hr_admin, organization_admin (all); hr_executive (department).

## Notes

- Payroll Admin reads leave in locked periods through `attendance:read-locked` (56).
- Module: `attendance`.

## Testing

1. Property test: balance equals the sum of entries for every generated sequence
2. The same idempotency key twice → one entry (unique index); the API returns the first
3. UPDATE and DELETE on the ledger are refused by the database for both runtime roles
4. Adjustment without a reason → 400; HR Executive outside their department → 404; the Auditor reads who, when, before and after
5. Opening-balance import with three bad rows → listed with row, column and reason; all-or-nothing commits none, partial commits the rest; re-import posts nothing
6. An employee sees only their own ledger; a manager sees the team's balances; another tenant's ids → 404
7. Available = balance − reserved + overdraft, shown with each part
8. All five states, 390px, keyboard
9. `npm run test`, `test:integration`, `lint`, `build` pass

# Leave Types and Leave Policy

## Overview

"Policy-driven leave balances that employees trust and payroll can consume." Leave types are configured by HR, and every rule about them — who is eligible, how they accrue, how much carries forward, what a request must satisfy — is versioned, effective-dated policy (spec 33), so a mid-year change applies from its date and never rewrites the past. This spec defines the configuration; the ledger, accrual and requests that use it are 58–60.

**Implements:** LVE-001 `[Config]`, LVE-002 `[Config]` (rules), LVE-003 `[Config]` (rules), §6.7 business rule "balance cannot go negative unless the policy permits a defined overdraft", §6.7 exception "policy change mid-year applies from its effective date", PLT-007 and AC-03 (leave), §10 design rule 6 (the policy line that blocks a request), OBJ-2.
**Depends on:** 48, 50, 33, 44

## Requirements

### Leave types

- `LeaveType { code, name, category casual | sick | earned | maternity | paternity | bereavement | marriage | unpaid | floating_holiday | other, paid, unit day | hour, status }` — identity only. Deactivated, never deleted. The demo tenant is seeded with casual, sick, earned and unpaid; a real tenant's types come from its policy (44).
- `/attendance/settings` → **Leave types & policies** tab (`leave:policy`).

### Policy type `leave_rules` (scopes none, entity, branch, group)

One config with a rule block per leave type:

- **Eligibility:** gender (any, or a list), minimum tenure in days, probation (allowed | not allowed | capped at N days).
- **Application:** half day allowed, minimum notice days, maximum days back, maximum consecutive days, document required when a request exceeds N days (with the document type). Weekly offs and holidays inside a request are **not** counted (the sandwich rule, LVE-008, is P2 and not offered).
- **Balance:** overdraft allowed (N days, default 0); excess handling `block | convert_to_unpaid` (§6.7 acceptance 1).
- **Accrual:** none | yearly grant at leave-year start | monthly accrual of X on day D; pro-rata for joiners (by days, or by months with a joining-day cut-off) with a rounding rule (none | nearest 0.5 | down to 0.5 | up to 0.5); probation (accrue but not usable until confirmation | no accrual until confirmation).
- **Year:** leave-year start month (default: the entity's `fiscalYearStartMonth`).
- **Carry-forward, expiry, encashment:** carry-forward cap, expiry of carried days after N months, what happens to the excess (lapse | encashable up to N days). Encashment is paid by payroll (PAY-011, Phase 3); spec 59 records it.
- Defaults are placeholders pending counsel (44 §4; statutory leave such as maternity in particular).

### Publishing permission

- `registerPolicyType` gains an optional `publishPermission` (default `policy:configure`); `leave_rules` declares `leave:policy` (existing key, PRD §7 "G (HR policies)"). Logged in `decisions-made.md`.

### Rule service

- `leaveRulesFor(employeeId, leaveTypeId, onDate)` (spec 33 resolver with the employee's as-of scope from 50's `policyScopeFor`) and `checkEligibility(employeeId, leaveTypeId, onDate)` → ok, or the failing rule quoted with its version ("Maternity leave: women only — Leave rules v2, company-wide"). Gender is read server-side for the check and never returned to a viewer without `employee:read-personal`.
- Hour-unit types (short leave, permission) keep balances in hours; day types in days, in steps of 0.5.

## Notes

- Floating holidays (48) are a type with category `floating_holiday`, an annual allowance and no carry-forward by default.
- Module: `attendance`.

## Testing

1. Maternity leave limited to women: another employee is ineligible and sees the rule quoted
2. Minimum tenure 90 days: an employee who joined 60 days ago is ineligible until day 90
3. AC-03: rules v2 (earned leave 1.5 → 1.75 a month) effective 1 Jan: 31 Dec resolves to v1, 1 Jan to v2
4. A Pune branch rule beats the company rule; a group rule beats the branch rule
5. An invalid config (negative carry-forward cap) → 400 naming `config.<type>.carryForwardCap`
6. Publishing `leave_rules` needs `leave:policy`: a custom role with only `policy:configure` → 403
7. A deactivated type disappears from the apply form and keeps its history; nothing deletes it
8. Eligibility responses never contain the employee's gender
9. `npm run test`, `test:integration`, `lint`, `build` pass

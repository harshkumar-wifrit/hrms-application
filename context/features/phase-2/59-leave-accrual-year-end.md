# Leave Accrual, Year-End Carry-Forward and Expiry

## Overview

The jobs that keep balances right without anyone touching them: accruals posted on the policy's schedule (pro-rata for joiners, held during probation where the policy says so, stopped at exit), a transparent adjustment when the policy changes mid-year, and the year-end carry-forward and expiry — which runs only after HR has seen a simulation of exactly what it will post and confirmed it.

**Implements:** LVE-002 (execution), LVE-003 (carry-forward and expiry; encashment recorded for payroll), AU-02, AU-03 ("simulation report before running; admin confirms"), NT-11 (named in §6.7 "balance low … expiring balances"; P2 in §16), §6.7 exceptions ("policy change mid-year applies from its effective date; the ledger records a transparent adjustment"; "a joiner mid-month receives pro-rata credit according to the configured rounding rule"), §17 high-risk area 2 ("accrual jobs are idempotent … year-end rollover matches a simulation").
**Depends on:** 58, 46 (probation end date), 35, 29, 30

## Requirements

### Accrual job (AU-02)

- Daily per tenant (a `JobSchedule` row): for each active employee and leave type, the accruals due under `leave_rules` on that date (monthly on day D; yearly at leave-year start; the pro-rata credit on joining) post `accrual` / `grant` entries keyed `accrual:{employee}:{type}:{period}`, so a rerun or a retried job posts nothing twice.
- **Joiners:** pro-rata by the configured method and rounding. **Probation:** per rule — no accrual until the `confirmation` event, or accrued but not usable until then. **Leavers:** nothing after the exit date. A yearly grant already posted is not clawed back on exit in Phase 2; settlement is PAY-011 (Phase 3) — *confirm with Aditya*.
- **Back-dated changes** (a joining date corrected, a transfer that changes the employee's rules) recompute the accruals due from the effective date; idempotency keys stop double posting and a difference posts as `policy_adjustment`.

### Mid-year policy change (§6.7 exception)

- When a new `leave_rules` version changes an employee's entitlement from a date, the next run posts **one `policy_adjustment`** entry with the pro-rata difference and an explanation: "Leave rules v3 from 1 Jul: 18 → 24 days a year; +3.0 for Jul–Dec".

### Year-end (AU-03)

- At each leave-year end per entity, HR (`leave:policy`) opens **Year-end** and runs a **simulation**: per employee and type, closing balance, carry-forward (capped), lapse, encashable days — on screen and as a CSV. Nothing is posted.
- HR confirms → a job posts `carry_forward`, `lapse` and `encashment_due` entries, keyed per employee, type and year, and records encashable days as `LeaveEncashment { status pending_payroll }` for Phase 3 (PAY-011). **The posted result equals the simulation** row for row; if the data changed since the simulation, confirmation is refused and HR re-runs it.
- Carried-forward days that expire after N months post `expiry` entries on the day (daily job).

### NT-11

- In-app, priority `low` (45's digest): when a balance will expire within the policy's window, and when an available balance falls below the policy's threshold — once per employee, type and period.

## Notes

- General policy simulation (LVE-010, UF-L) is P2 and not built; the year-end simulation is the one AU-03 requires, written so LVE-010 can reuse it.
- Module: `attendance`.

## Testing

1. Monthly accrual of 1.5 earned leave on the 1st: running the job twice that day → one entry; after three months the balance is 4.5
2. Calendar leave year, yearly 12 days, pro-rata by months with a 15th-of-month cut-off, joining 16 March → 9.0 days (April–December)
3. Mid-year policy change → exactly one `policy_adjustment` with its explanation; rerun → none added
4. Year-end: simulation CSV, then confirm → posted entries equal the simulation row for row; rerun posts nothing; data changed after the simulation → confirmation refused
5. Expiry posts on the right date; NT-11 sent once per window
6. Probation "no accrual until confirmation" → nothing until the confirmation event, then accrual from its date as configured
7. An exited employee accrues nothing after the exit date
8. Each tenant's job runs in its own tenant context; no cross-tenant posting
9. `npm run test`, `test:integration`, `lint`, `build` pass

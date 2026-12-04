# Approval Delegation, SLA Timers, Escalation

## Overview

"Approvals that never stall" (OBJ-4): every approval has an owner, a deadline and an escalation path. This spec adds temporary delegation, SLA timers with reminders at 50 % and 90 %, automatic escalation, and HR reassignment of stuck requests on top of the core engine.

**Implements:** APR-003, APR-004, AU-04, NT-02, NT-03, §7 rule 4 (temporary delegation), §6.2 exceptions ("circular delegation is rejected at configuration time"), AC-04, UF-H (misconfiguration safeguards, alert part).
**Depends on:** 37, 29

## Requirements

### Delegation (APR-003, §7 rule 4)

- `Delegation { id, tenantId, delegatorUserId, delegateUserId, kind approvals|permission, permission?, fromDate, toDate, reason, status active|ended|revoked, createdAt }`. Max length is a tenant setting (**default 30 days**), reason **required**, audited (`delegation.create|revoke`), both parties notified.
- A delegate **inherits only the delegator's approver role for requests inside the delegator's scope** and for the date range; actions they take are recorded as `delegatedFromUserId` and **marked "on behalf of" in history**. The delegate cannot approve their own requests or anything their own SoD rules forbid.
- **Cannot be delegated** (non-delegable list): role administration, payroll approval by the preparer, audit-log access (spec 28's `NON_DELEGABLE`). The API refuses them.
- **Circular delegation** (A→B→A, or any cycle, in overlapping ranges) is rejected when it is created, naming the cycle. A delegate who is themselves out is not eligible (resolved at routing time).
- A delegator who is also a requester is unaffected; delegations end automatically (job) and early on revoke.

### SLA and reminders (APR-004, NT-02, NT-03)

- `slaHours` per step from the chain, `dueAt` computed at activation using **working time** — for Phase 1, calendar hours; the working-calendar refinement comes with holidays (LVE-007). Documented, not hidden.
- Job (spec 29, runs every few minutes, idempotent): at **50 %** and **90 %** of the SLA send NT-02 once each; stops as soon as the step is acted on. At **100 %** it escalates: the step becomes `escalated`, a new step goes to the **next approver** (the approver's manager as of today, else HR), NT-03 notifies the next approver **and HR** once, and the history shows the escalation (AC-04). Every automatic reroute writes an audit entry (AU-04).
- Escalation never auto-approves anything.

### Routing around absence

- At routing time and on escalation, an approver who is **on leave** (once leave exists) or has an **active delegation** is swapped for the delegate; until leave exists only delegation applies — the code path for leave is a documented extension point (AC-04 fully satisfied when Phase 2 lands).

### HR reassignment

- `POST /api/approvals/:id/reassign` (`approval:configure`, `hr_admin`/`super_admin`): moves the current step to another eligible approver with a **required reason**; audited, both parties notified, previous step kept in history.

### Alerts

- A chain step that currently has **no eligible approver** (e.g. nobody holds the role) raises an alert to HR on submit and is shown on the HR dashboard list from spec 39's configuration screen.

## Notes

- Notification wording must not leak request content to a delegate beyond what the delegator could see.
- All timers are UTC instants; display in tenant timezone (the standing rule).
- The 50/90/100 % thresholds are constants in this spec; making them per-chain settings is a Phase 2 question.

## Testing

1. Delegation A→B for Mon–Fri: B sees A's inbox items, acts, history says "on behalf of A"; Saturday B no longer can
2. Delegating role administration or audit access → refused; reason missing → 400; over the max days → 400
3. A→B then B→A overlapping → rejected naming the cycle
4. Step with 24 h SLA: reminder at 12 h and at ~21.6 h, none duplicated on re-runs; at 24 h it escalates to the manager's manager, NT-03 sent once to next approver and HR, history shows it
5. Acting before the deadline stops reminders and escalation
6. No eligible approver at the next level → HR; every reroute has an audit row
7. HR reassignment needs a reason, is audited, old step retained
8. A delegate cannot approve their own request or an SoD-conflicting one
9. Cross-tenant ids → 404; delegations end automatically at `toDate`
10. `npm run test`, `test:integration`, `lint`, `build` pass

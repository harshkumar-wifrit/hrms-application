# Approvals Around Absence and Working-Time SLAs

## Overview

AC-04: "Given a request pending approval, when the approver is **on leave** or has left, then the request routes to the delegate or next approver without manual intervention." Spec 37 handled "has left" and spec 38 handled delegation, leaving two documented extension points for Phase 2: routing around an approver who is on leave, and an SLA clock that counts working time instead of calendar hours. Now that leave, holidays and schedules exist, this spec fills both, adds substitute suggestions to delegation (UF-H), and closes the spec 37 todo about disabled logins.

**Implements:** AC-04 (complete), APR-003 and APR-004 extensions noted in spec 38 ("routing around absence"; "working-calendar refinement comes with holidays"), §6.2 exception (approver leaves mid-flight — extended to a disabled login), UF-H ("calendar of leaves for substitute suggestions"), PRD §7 Team Lead "A if delegated", §17 high-risk area 6.
**Depends on:** 60, 38, 48, 50

## Requirements

### On-leave routing

- An approver is **away** on a date when an approved full-day leave (60) covers it; half days do not count. Read through the leave module's service.
- When a step is routed or activated and its approver is away: their active delegate (38), if the delegate is not away; otherwise the next approver (their manager as of today, else HR) — spec 38's rules, an `approval.reroute` audit row with reason `on_leave`, NT-01 to the new approver.
- Steps already pending on someone whose leave starts are rerouted the same way by a job at the start of the tenant's day. When the leave ends nothing moves back (documented).
- **Disabled login** (spec 37 todo): disabling a user in Settings → Users reroutes their pending steps like an exit, in the same transaction.

### Working-time SLA

- `dueAt` counts the step's SLA hours **only on the approver's working days**: their weekly offs and holidays (48–50), and full-day leave, are skipped. When the tenant's `attendance` module is off, calendar hours stay (spec 38's behaviour). The 50 % and 90 % reminders (NT-02) use the same clock.
- The step shows the computation: "Due Mon 10:00 (Sat–Sun skipped)".

### Substitute suggestions (UF-H)

- Creating a delegation (38) lists suggested delegates: people whose approver reach covers the delegator's requests and who are not away during the range; choosing someone away for part of the range shows a warning naming the days.

### Request types

- `leave`, `leave_cancellation`, `regularization` and `resignation` appear in spec 39's chain configuration with their default chains and SLAs; their previews (39) use the same away rules.

## Notes

- Escalation still never approves anything (spec 38).
- Module: none (approval engine); the away and working-day checks are skipped when `attendance` is off.

## Testing

1. **Given a request pending approval, when the approver is on leave or has left, then the request routes to the delegate or next approver without manual intervention** — three cases: delegate present; no delegate → the approver's manager; approver exited → their manager; each with an audit row and history entry
2. A leave starting tomorrow: the day-start job reroutes the pending steps once; rerunning → nothing more
3. 24-hour SLA submitted Friday 10:00, approver off Saturday and Sunday → due Monday 10:00; with Monday a holiday → Tuesday 10:00
4. A half-day leave does not reroute
5. Disabling an approver's login reroutes their steps in the same transaction, audited
6. Delegation suggestions exclude people away in the range; picking one away on two days warns naming them
7. A Team Lead approves only while delegated
8. `attendance` module off → calendar-hour SLA unchanged from spec 38
9. `npm run test`, `test:integration`, `lint`, `build` pass

# Resignation Workflow and Notice Calculation

## Overview

The second half of §18's move ("the resignation workflow move[s] into Phase 1 and 2 because payroll needs … leavers … handled correctly before Phase 3"). An employee submits a resignation; the manager and HR are told at once; it goes through approval and HR acceptance; the system proposes the last working day from the notice policy and the employee's agreement, shows which policy it used, and HR may adjust it with a reason. Acceptance schedules the exit on the employee's history. Clearance, exit interview, settlement, letters and access revocation are later phases.

**Implements:** ONB-006 `[Config]`, NT-21, W-5 steps 1–2, §6.12 business rules ("the system proposes [the last working day]; HR can adjust with a reason"; "notice buyout or waiver needs approval and flows into the final settlement"), §6.12 exception ("employee withdraws resignation before acceptance"), §6.12 acceptance criterion 1.
**Depends on:** 35, 37, 38, 33, 30

## Requirements

### Notice policy (`[Config]`)

- Policy type `notice_period` (spec 33; scopes entity, branch, group): notice length for employees on probation and for confirmed employees, each in **days or months**. The agreement: an optional `Employee.noticePeriodOverride` (days or months) that HR sets on the Job tab, audited; it wins over the policy.
- **Proposed last working day:** notice runs from the day after submission. Days: submission date + N calendar days (1 March + 60 days = 30 April). Months: the same day N months later, minus one day (1 March + 2 months = 30 April). Both shown with their source: "Notice period v2 — 60 days, company-wide" or "Contract override — 90 days".

### Submission (employee, `resignation:submit`, self)

- `/ess/resignation`: reason (category + text, required), optional preferred last day. A preferred day earlier than proposed records a **shortfall** and asks whether the employee requests a waiver or a buyout.
- The proposed last working day and its source are shown **before** submit.
- One open resignation per employee. Creates `Resignation { employeeId, submittedOn, reason, preferredLastDay?, noticeSource, policyVersionId?, proposedLastDay, agreedLastDay?, shortfallDays, shortfallDecision waiver | buyout | none, status }` and an `ApprovalRequest` (source `resignation`).
- **NT-21** (IN, EM; priority `normal`) to the manager and HR immediately. The manager, when they are also the first approver, gets one notice (NT-21), not NT-21 and NT-01.

### Approval and acceptance

- Default chain published for `resignation`: reporting manager → HR Admin (role). The final HR step is the **acceptance**. Editable in spec 39.
- At acceptance HR may set an agreed last day different from the proposed one, with a **required reason** (audited). A shortfall's waiver or buyout is decided in this step and stored for full and final settlement (PAY-011, Phase 3).
- `onApproved`: a future-dated `exit` `EmploymentEvent` on the agreed last day, reason "resignation" (spec 35 applies it on the day; a date inside a locked period is refused or moved per spec 35); NT-04 to the employee.
- Reject (comment required) and send back follow the engine. **Withdrawal before acceptance** → `withdrawn`, pending steps cancelled (§6.12 exception; there are no clearance tasks to cancel yet).
- After acceptance a resignation cannot be withdrawn in Phase 2 — the PRD only describes withdrawal before acceptance (*confirm with Aditya* whether HR may retract an accepted one).

### HR view

- `/core-hr/exits` (`resignation:manage`): open resignations and accepted ones with their last working day and notice remaining, within the viewer's scope; filters by entity, branch, department, month.

### Permissions (templates + back-fill)

- `resignation:submit` — added to `SELF_SERVICE` (self, every template). `resignation:manage` — hr_admin, organization_admin (all); hr_executive (department).

## Notes

- Module: `core_hr`. Not built here: exit clearance (ONB-007, AU-08), exit interview (ONB-008), settlement trigger (ONB-009, Phase 3), relieving letters (ONB-010), access revocation on the last day (ONB-011, AU-09) and the absconding/termination path (§6.12 exceptions). The login of an exited employee stays as `todos.md` describes until AU-09.
- The accepted last day feeds RPT-A1's "on notice" label (67) and the HR dashboard's leavers counter (70).

## Testing

1. **Given a 60-day notice policy and resignation on 1 March, when HR accepts it, then the proposed last working day is 30 April (shown with the policy used)** — "and tasks are created for each clearance owner" is ONB-007 (P2, Phase 4): n/a until then
2. Months unit: 2 months from 1 March → 30 April; a 90-day contract override wins and is shown as the source
3. NT-21 to the manager and HR on submit; the manager as first approver gets exactly one notice
4. HR sets 15 April with a reason → shortfall 15 days, waiver recorded, audit row; without a reason → 400
5. Acceptance creates the future exit event; on 30 April the apply-due job makes the employee exited; as-of reads before then show them active
6. Withdraw before acceptance → `withdrawn`, steps cancelled, no event; withdraw after acceptance → refused
7. A second open resignation → 409; a manager cannot submit for a report; nobody accepts their own
8. Manager sees only their team's resignations; another tenant's id → 404
9. All five states, 390px, keyboard
10. `npm run test`, `test:integration`, `lint`, `build` pass

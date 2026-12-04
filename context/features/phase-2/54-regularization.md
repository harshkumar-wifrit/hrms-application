# Attendance Regularization

## Overview

W-2 end to end: a missing punch or short day is flagged the next morning (spec 53); the employee asks for regularization with a reason and optional evidence, within a monthly cap; the manager approves or rejects through the approval engine, a rejection needing a comment; approved days are recomputed, subject to the lock; frequent requests show the manager an advisory note, never a penalty. It is the attendance module's first approval source type and its dispute path for the data shown to employees.

**Implements:** ATT-008 `[Config]`, W-2 steps 2–5, NT-04 (decisions), NT-08 (named in §6.6 "approaching monthly cap"; P2 in §16), §6.6 acceptance criterion 2 (the refusal path; locks are created in 56), MGR-001 (context to decide), UF-O (dispute path for attendance), §6.2 (through the engine: delegation, SLA, escalation).
**Depends on:** 53, 37, 38, 36, 52

## Requirements

### Policy type `regularization` (scopes none, entity, branch, group)

- `monthlyCap` (per attendance period, spec 50), `allowedKinds` (missing in, missing out, wrong time, on duty outside the office — the list is confirmed in 44), `maxDaysBack`, `evidenceRequiredFor[kinds]`. A reason is always required.

### Request (`attendance:regularize`, self)

- From a day on "My attendance" (55) or the NT-07 link: kind, corrected in and/or out time (branch zone), reason, optional evidence (spec 36 upload, document type `regularization_evidence`).
- Checks: inside `maxDaysBack`; **not a locked date** — refused with "This day is in a locked period (1–31 Oct). Ask HR for an override." (`isDateLocked`); the cap: pending + approved requests in the period; at the cap → refused naming it; one open request per day.
- Creates `Regularization { employeeId, date, kind, requestedIn?, requestedOut?, reason, status }` and an `ApprovalRequest` (source `regularization`). The source registers `attendance:approve` as the permission its approvers must hold (an optional `approvePermission` added to `registerApprovalOutcome`, checked by the engine on top of `approval:act`). Default chain: reporting manager.
- **NT-08** (IN, priority `normal`) when the submitted request leaves exactly one allowed in the period (§16 "at the second last allowed request").

### Decision

- `onApproved`: re-checks the lock — if the day is now locked the approval is refused with the HR-override message (§6.6 acceptance) and the request stays pending; otherwise the regularization becomes an input to the day and recomputation is enqueued in the same transaction (53, revision reason `regularization`).
- Reject needs a comment (engine); NT-04 carries it. Withdraw before the decision.
- The approver's detail (MGR-001): the day's raw punches, current status and explanation, the requested times, the employee's count this period against the cap, the evidence (spec 36 access rules).

### Advisory note (W-2 step 5)

- Per employee and period, the number of regularization requests; at or above a configured share of working days (policy `advisoryThresholdPercent`, default 20) the employee appears in an **advisory list** for their manager (shown on 69) with neutral wording ("for context"). It changes no status, pay or approval.

### Permissions (templates + back-fill)

- `attendance:regularize` — added to `SELF_SERVICE`. `attendance:approve` (introduced in 52) is what approves; a Team Lead approves only through delegation (spec 38; PRD §7 "A if delegated").

## Notes

- Requests appear in `/requests` (spec 40) with the current holder and escalation time (SSP-002) with no extra work.
- Module: `attendance`.

## Testing

1. Missing out punch on 3 Nov → request with 18:30 → manager approves → the day is recomputed present, with a `regularization` revision
2. Reject without a comment → refused by the UI and the API; with one → the employee sees the reason (NT-04)
3. Cap 3: the second request raises NT-08 once; the fourth is refused naming the cap
4. **Given a locked month, when a manager approves a regularization for a locked day, then the system refuses and tells them to request an HR override** (lock row inserted directly until 56)
5. An approver outside the team cannot act; a delegate can (38); a Team Lead without a delegation cannot
6. Evidence is visible to the approver, HR and the employee, and to nobody else
7. The advisory list names a frequent requester; their days, pay and requests are unaffected
8. A second open request for the same day → 409; another tenant's id → 404
9. The request shows in `/requests` with holder, age and escalation time
10. All five states, 390px, keyboard
11. `npm run test`, `test:integration`, `lint`, `build` pass

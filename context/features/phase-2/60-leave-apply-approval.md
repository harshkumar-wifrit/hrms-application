# Leave Application, Approval and Cancellation

## Overview

W-1: the employee applies; the system checks balance, eligibility, notice and team conflicts and explains any block with the policy line that caused it; the manager decides through the approval engine; on approval the ledger is debited, attendance shows leave and the calendar updates; cancelling reverses the ledger, and once the leave has started the approver must consent. On a phone the whole application should take under 30 seconds. This replaces the placeholder `LeaveRequest` model.

**Implements:** LVE-004, W-1 steps 1–3 and 5 and its exceptions, §6.7 business rules (no negative balance unless the policy permits an overdraft; leave overlapping a locked period requires HR; cancelling after the start needs the approver's consent), §6.7 acceptance criterion 1, §6.7 user story ("apply for a half day, and cancel before approval"), NT-01, NT-04, §10 journey "employee applies for leave — under 30 seconds on a phone", §10 design rule 6, §6.6 precedence ("approved leave over absent"), AC-01, §11 sensitive fields (medical documents excluded from manager views).
**Depends on:** 58, 57, 49, 48, 53, 56, 37, 38, 36

## Requirements

### `LeaveRequest` (replaces the placeholder)

- `employeeId, leaveTypeId, fromDate, toDate, fromSession full | first_half | second_half, toSession, hours (hour types), days (computed), unpaidDays, reason, documentIds, status pending | approved | rejected | withdrawn | cancelled | cancellation_pending, approvalRequestId`. Check no code uses the old model or `LeaveStatus` before replacing them.
- **Days counted** from the employee's own calendar: weekly offs and holidays (48–50) are excluded, each excluded day shown with why.

### Apply (`leave:apply`, self; HR on someone's behalf with `leave:adjust`)

- Form (`/ess/leave/apply`): type, dates and sessions, reason, document if required. A live preview shows the days counted, balance before and after, eligibility, notice, and team conflicts (61). Every block quotes its rule and version (design rule 6), linking the policy document when one exists (65).
- Checks: eligibility, minimum notice, maximum days back, maximum consecutive days, overlap with own pending or approved leave (refused), overlap with present days (warning), required document, and **balance**: available (with reservations and overdraft). When it is insufficient the policy decides — **block** (showing what is available), or **convert the excess to unpaid only if the policy allows it and the employee confirms** (W-1 exception); the request records and shows which.
- **Locked period** (56): a date inside it → refused for the employee: "This leave touches a locked period (1–31 Oct). HR must process it as an adjustment." HR may apply on behalf through the override, which queues a `PostLockAdjustment`.
- Submit → `ApprovalRequest` (source `leave`, `approvePermission` `leave:approve`; default chain: reporting manager); the days are **reserved** (not in the ledger); NT-01 to the approver.

### Decision

- `onApproved`: a `debit` for the paid days (key `leave:{requestId}`), unpaid days recorded for loss of pay (62), recomputation of the dates enqueued (53) so they show `leave`; NT-04.
- `onRejected`: reservation released; NT-04 with the comment. Reject needs a comment (engine).
- **Edit while pending** starts a new round (the engine's send-back and resubmit pattern); the earlier round stays in the history. **Withdraw while pending** → `withdrawn`, nothing posted.

### Cancel an approved leave (W-1 step 5)

- **Before it starts:** the employee cancels → a `reversal` entry, recomputation, NT-04 confirming it.
- **After it has started:** a `leave_cancellation` approval request to the approver of the original leave (their consent, §6.7); on approval the remaining days from a chosen date are reversed. Dates inside a locked period need the HR override.

### Certificates

- A sick-leave certificate uses a document type in the `medical` field group (spec 36): an approver without `field:medical:read` sees "certificate attached", never the file; HR sees it (§11 "excluded from manager views").

## Notes

- Requests appear in `/requests` (spec 40) with holder, age and escalation time; the calendar strip in the inbox is spec 61.
- Module: `attendance`.

## Testing

1. **Given 1.5 days of casual leave, when an employee applies for 2 days, then the system blocks it or converts the excess to unpaid, as the policy states, and shows which** — both policies; conversion only after the employee confirms
2. Monday–Friday with a Wednesday holiday → 4 days, the Wednesday shown as excluded
3. Approve → one debit, the days show `leave` after processing, the balance drops; a retried approval handler → still one debit
4. Reject without a comment → 400; with one → reservation released, NT-04 with the reason
5. Cancel before the start → reversal, balance restored; after the start → a cancellation request to the original approver; approved → remaining days reversed
6. A date in a locked period → the employee is refused with the HR message; HR on behalf → an adjustment is queued
7. A manager approves only their team; a delegate can (38); nobody approves their own leave; the manager sees "certificate attached" but cannot download it; HR can
8. Overlap with an approved leave → 409; eligibility failure quotes the rule
9. Half-day leave on the first half and present in the second → leave 0.5, payable 1
10. The apply flow at 360 px with keyboard; all five states (the 30-second journey is timed in 71)
11. `npm run test`, `test:integration`, `lint`, `build` pass

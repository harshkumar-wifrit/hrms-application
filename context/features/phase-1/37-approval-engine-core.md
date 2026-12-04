# Approval Engine — Core (Chains, Steps, Actions, History)

## Overview

One routing engine for every approval, so leave, expense, regularization, resignation and profile changes behave the same. This spec builds the core: chain definitions, resolving a request's steps, acting on them, immutable history and the inbox query. Delegation and SLA escalation are spec 38, the configuration screen spec 39, the employee/manager screens spec 40. The engine is an internal service other modules call; it is not a product screen by itself.

**Implements:** APR-001, APR-002, APR-005, APR-006, §6.2 business rules ("a change to the chain does not affect requests already in flight", "withdrawn requests cancel all pending steps", "if a step has no eligible approver the request escalates to HR and an alert is raised"), NT-01, NT-04, AC-04 (with 38), §17 high-risk area 6.
**Depends on:** 25, 30, 33, 35

## Requirements

### Schema (migration `approvals`)

- `ApprovalChain { id, tenantId, requestType, version, steps Json, status draft|active|retired, effectiveFrom, createdBy }` — stored through the spec-33 versioning pattern (a change is a new version; requests snapshot the version they started with).
- Step definition: `{ kind: reporting_manager | department_head | role | user, roleCode?, userId?, level?, condition? ({ field, op, value }, e.g. amount > 50000 or branch = X), slaHours? }`.
- `ApprovalRequest { id, tenantId, requestType, sourceType, sourceId, requesterEmployeeId, requesterUserId, status pending|approved|rejected|sent_back|withdrawn|cancelled, currentStep, chainSnapshot Json, payload Json (the facts conditions use; never protected fields), submittedAt, closedAt? }` — one open request per `(sourceType, sourceId)`.
- `ApprovalStep { id, requestId, tenantId, index, resolvedApproverEmployeeId, resolvedApproverUserId, status pending|approved|rejected|skipped|escalated, actedByUserId?, actedAt?, comment?, dueAt?, delegatedFromUserId?, escalatedFromStepId? }`.
- `Department.headEmployeeId?` added (for `department_head` steps).
- Indexes: `(tenantId, resolvedApproverUserId, status, createdAt)` (the **inbox query**, PRD §11), `(tenantId, requesterUserId, status)`, `(tenantId, sourceType, sourceId)`.
- RLS + scoping on all three.

### Service API (internal, called inside the caller's transaction)

- `submitApproval(tx, { requestType, sourceType, sourceId, requester, payload })`: loads the active chain, snapshots it, **resolves every step's approver as of today** from the live hierarchy (spec 35), writes the request + steps, notifies step 1 (NT-01, link only, no sensitive figures), audits `approval.submit`. A request type with no active chain is a configuration error (clear message), never an auto-approve.
- Outcome handlers: `registerApprovalOutcome(sourceType, { onApproved, onRejected, onSentBack, onWithdrawn })`, run **in the same transaction** as the final step so the downstream change (profile update, later a leave balance) and the decision commit together or not at all.
- Phase 1 registers one real source type (`profile_change`, spec 40) and a `generic` test type used only by the suite.

### Rules

- **Self-approval is impossible** (APR-002): an approver may not be the requester, nor anyone in the requester's **subordinate line**, nor the same person who already acted earlier in the chain (flagged, skipped to the next eligible). Segregation of duties across *all* the user's roles is evaluated (spec 26).
- A step with **no eligible approver** escalates to HR (`hr_admin` scope) and raises an alert (NT-24-style) — it is never skipped silently.
- Approver leaves the company mid-flight (`status exited`): pending steps reroute to the manager's manager (as of today).
- Actions (all in one transaction with audit, authorised by "is the resolved approver and inside my data scope"): **approve**, **reject** (comment **mandatory**, APR-005), **send back** (requester edits and resubmits, same request), **withdraw** (requester only; cancels every pending step). Acting on a non-current or closed step is a 409. Concurrent approvals of the same step: exactly one wins (row lock).
- **History is immutable once closed** (APR-006): a trigger blocks `UPDATE`/`DELETE` on steps/requests with `closedAt` set; no route edits history. HR reassigning a stuck request (PRD §6.2) is a new step row with an audit entry and reason, not an edit.
- Decisions notify the requester immediately with the reason on rejection (NT-04).

### API

- `GET /api/approvals/inbox?status=&type=&cursor=` (pending for me, oldest first, with age), `GET /api/approvals/mine` (requests I submitted, with "who holds it" — SSP-002), `GET /api/approvals/:id` (steps, comments, history; visible to requester, approvers, HR scope, auditor), `POST /:id/{approve,reject,send-back,withdraw}`.
- Permission `approval:act`; scope is the approver's data scope (a manager sees only reports' requests). Another tenant's or invisible request → 404.

## Notes

- Conditions are intentionally tiny (one field, a comparator, a value); the visual builder is P3 (APR-008, Automation Studio).
- Bulk approval (APR-007, P1) arrives with the inbox UI (spec 40) because it only needs a UI over `approve`.
- Payload must not contain protected fields; the engine stores what conditions and the inbox need to show.

## Testing

1. Generic request with chain [reporting manager → finance role if amount > 50,000]: amount 60,000 → manager approves → moves to finance, **not** final; amount 10,000 → approved after the manager (PRD acceptance)
2. Requester cannot approve own request; a person in the requester's subordinate line cannot; the same user cannot approve two steps
3. No eligible approver → escalates to HR and raises the alert; nothing is skipped silently
4. Reject without comment → 400; send back reopens for the requester; withdraw cancels pending steps and notifies
5. Changing the chain after submission does not affect the in-flight request
6. Closed request: raw `UPDATE`/`DELETE` of its steps fails; approve/reject on it → 409
7. Two simultaneous approvals → one 200, one 409; outcome handler runs once
8. Outcome handler failure rolls back the decision (request stays pending)
9. Manager sees only their reports' requests; other tenant's id → 404; inbox query uses its index (explain check)
10. `npm run test`, `test:integration`, `lint`, `build` pass

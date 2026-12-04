# Requests Inbox and Self-Service Profile Changes

## Overview

The first real use of the approval engine, and the screens people actually see: the persistent **Requests** entry (what I submitted, what is waiting on me), the manager/HR approvals inbox with context to decide, and employees editing their own profile through approval. Leave and attendance requests plug into the same screens later without changes.

**Implements:** EMP-004, SSP-002, MGR-001, APR-007 (bulk approve for low-risk types), PRD §10 navigation ("a persistent Requests entry is the same for everyone"), §10 design rules 1 (inbox first) and 3 (one status vocabulary), §6.5 acceptance ("a bank detail edit by an employee: the old value stays active for payroll until HR approves"), §6.17 acceptance (sections absent, not hidden), NT-01, NT-04, UF-O (data-correction path, basic).
**Depends on:** 39, 34

## Requirements

### Requests screen (`/requests`, every tenant role)

- Two tabs: **Waiting on me** (inbox, shown for anyone with pending steps) and **My requests**. The latter shows each request with its status, the **name of the current approver, the age, and when it will escalate** (SSP-002).
- Inbox is a two-pane layout on desktop (list by age with a coloured age marker + type icon / detail with requester, what changes — old vs new —, policy checks, history) and a stack of cards on mobile with the two key fields visible (PRD §10 design rule 5). Actions: **Approve, Reject (comment required), Send back**. Median-under-10-seconds target: the detail must contain everything needed without opening another screen.
- **Bulk approve** (APR-007) only for request types flagged `lowRisk` when they register with the engine. Bank-detail and statutory-identifier changes are **not** low-risk and can never be bulk-approved; Phase 1 therefore has no bulk-approvable type yet, and the mechanism is tested with the engine's `generic` test type.
- Status vocabulary is the PRD's: draft, pending, approved, rejected, escalated, locked, each with the same colour **and icon** everywhere (never colour alone); added to `lib/status.ts`.
- Sidebar: a "Requests" entry with a pending-count badge for everyone; the existing disabled "Leave"/"Attendance" items stay disabled.

### Self-service profile edits (EMP-004)

- Employees can edit their own profile data. Fields are either **sensitive** (the edit goes through approval) or **non-sensitive** (saved immediately, audited). Phase 1 default: **sensitive = bank details, legal name, statutory identifiers**; everything else (phone, address, emergency contacts, education, personal email) saves directly. *Confirm this default list with Aditya.* Making the list a tenant setting is a later refinement.
- A sensitive edit creates an `ApprovalRequest` (`profile_change`) carrying old/new (masked for display where the viewer lacks the permission). **The old value stays in force until HR approves** — for bank details the new `BankAccount` row is `pending` and the old stays `active` for payroll; on approval the outcome handler swaps them in one transaction (and writes the employee-timeline/audit entries); on reject nothing changes.
- The approver for bank/statutory changes is `hr_admin` (not the manager) and **cannot be the same person who submitted** (e.g. an HR admin editing their own bank details needs another approver — PRD §7 rule 2).
- Notifications: NT-01 to the approver, NT-04 to the employee with the rejection reason.

### Data-correction path (UF-O, basic)

- Every figure the employee sees about themselves on the profile has a **"Report an error"** action creating a `profile_correction` request to HR with a free-text note; HR resolves it (fix the record, or reject with a reason). No scoring or analytics are involved yet.

### Manager inbox context

- For a manager, request detail shows the team calendar strip **only when a leave request** exists (Phase 2); in Phase 1 it shows requester, change and history.

## Notes

- Requests are visible according to the engine's rules (spec 37): requester, resolved approvers, HR scope, auditor.
- The `/ess` employee home (placeholder from spec 08) gains a "Waiting on others" card reusing the same query; the full employee home is Phase 2.

## Testing

1. Employee changes their bank account → request created, old account still `active`, new `pending`; HR approves → swapped in one transaction with audit; reject → nothing changes and the employee sees the reason
2. HR admin edits own bank → routed to a *different* approver; cannot approve it themself
3. Non-sensitive field (phone) saves directly with an audit row
4. "My requests" shows current approver name, age and escalation time; inbox ordered by age
5. Reject without a comment is blocked in the UI and the API
6. Bulk approve works for a `lowRisk` test type and is unavailable (UI and API) for bank/statutory changes
7. A manager sees only their reports' requests; a bank-change detail shows masked values to a viewer without `field:bank:read`
8. "Report an error" creates a correction request HR can resolve
9. Sidebar badge counts update after acting; mobile card layout, keyboard use, light/dark, all five states
10. `npm run test`, `test:integration`, `lint`, `build` pass

# Team Leave Calendar and Conflict Warnings

## Overview

"As a manager, I see who else is on leave before approving." A team calendar, a configurable warning when too much of a team would be away at once, and the calendar strip beside a leave request in the approvals inbox that spec 40 left for Phase 2 — so a manager can decide without opening another screen.

**Implements:** LVE-006 `[Config]`, MGR-001 (leave context: the §10 wireframe's "team calendar strip for leave requests"), §6.7 user story 1 (second half), W-1 steps 1–2 (team conflicts), §10 journey "Manager clears the inbox — see request with team calendar; median under 10 seconds per item".
**Depends on:** 60, 40, 48

## Requirements

### Team calendar

- `/team/calendar` (managers, team leads, department heads and HR within their `leave:read` scope) and **Team** on `/ess/leave` for employees: a month view of approved leave, pending leave (marked with an icon, never colour alone), holidays, picked optional holidays and weekly offs.
- Managers and HR see the leave type. **Employees see colleagues only as "away"** — no type, no reason (data minimization; *confirm with Aditya*).

### Conflict rule (`[Config]`)

- Policy type `leave_conflict` (scopes none, entity, branch, group): team basis — same primary manager (default) or same department; threshold percent (default 30); minimum team size for the rule to apply (default 4); whether pending leave counts (default yes).

### Conflict warning

- The apply preview (60) and the approval detail show a **warning** when, on any requested day, the share of the team away would exceed the threshold: the days and the count ("3 of 8 away on 12 Dec"). It never blocks a request (LVE-006 says "warning").

### Inbox strip

- In `/requests` (spec 40), a leave request's detail shows a strip of the requested dates ± 3 days: who else is away, holidays, the conflict warning. On a phone the strip becomes a short list.

## Notes

- NT-10 ("leave starting tomorrow for a team member", P3, off by default) is not built.
- Module: `attendance`.

## Testing

1. Team of 8, threshold 30 %: two approved on 12 Dec, a third applies → warning "3 of 8 away on 12 Dec"; still submittable
2. Team of 3 (below the minimum size) → no warning
3. A policy version switching the basis from manager to department changes who counts from its date
4. An employee sees "away" with no type; the manager sees the type; people outside the viewer's scope are absent from the JSON
5. The inbox strip lists exactly the right people and holidays for the dates
6. Pending leave is distinguished by icon and label, not colour alone
7. All five states; the strip at 360 px; keyboard
8. `npm run test`, `test:integration`, `lint`, `build` pass

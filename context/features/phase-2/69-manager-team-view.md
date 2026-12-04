# Manager Team View and Live Attendance Board

## Overview

"As a manager, I see who is in, late or absent today, and approve corrections in one place." A live board of today's attendance for managers and HR (present, absent, late, on leave, not yet punched) and the manager dashboard the PRD describes: pending approvals by age, upcoming leave, overdue tasks, probation and confirmation dates, items to review, and the advisory note for frequent regularizations. Supersedes the manager half of paused spec 20.

**Implements:** MGR-002, ATT-012, §10 manager dashboard (screens: approvals inbox, team today, team calendar, probation and confirmation due; widgets: who is in or out, pending approvals by age, upcoming leaves, overdue tasks), §6.6 user story 2, W-2 step 5 (advisory note), §6.17 acceptance, MGR-003.
**Depends on:** 53, 52, 54, 60, 61, 46

## Requirements

### Live board (ATT-012)

- `/team` → **Today** for managers, team leads and department heads (their scope), and `/attendance/today` for HR (its scope, filters by entity, branch, department). Counts and lists computed **live** from today's punches, schedules, holidays and approved leave with the evaluator (50) — not from the nightly table:
  - **present** (punched in on time) · **late** (punched in after grace) · **not yet punched** (no punch, the day's half-day cut-off not reached) · **absent** (no punch after the cut-off) · **on leave** · **weekly off / holiday**.
  - The half-day cut-off is the shift start + the rules' `halfDayIfLateBeyondMinutes`, or the shift's midpoint when that rule is not set.
- Refreshes every minute and on focus. Each count opens its list; each person opens their day (55).

### Manager widgets

- **Pending approvals by age** (link to `/requests`) · **upcoming leave** in the next 7 days (61) · **overdue tasks** owned by the manager or their team (46) · **probation ending and confirmations due** in the next 30 days (46) · **items to review** (unreviewed punch flags, 52; day exceptions, 55) · **advisory notes** (54): frequent regularizations, worded neutrally ("for context") with the count and period — never a score or a ranking.
- Team goals and reviews due are Phase 4 (PRF-001) and absent.

### Drill-in

- A team member opens their profile (spec 34); salary and bank sections are **absent** for a manager without the field permission (§6.17 acceptance, re-verified here).

## Notes

- Module: `attendance` for the board and attendance widgets; the others follow their own modules.

## Testing

1. **Given a manager with no salary permission, when they open a team member's profile, then salary and bank sections are absent, not merely hidden by styling**
2. Shift 09:30, grace 10 minutes, `halfDayIfLateBeyondMinutes` 240 (cut-off 13:30): at 09:35 with no punch → not yet punched; at 13:45 with no punch → absent; a punch at 09:45 → late
3. Each count equals its list's length; approved leave shows as on leave; a branch holiday shows as holiday
4. Team scope only; HR scoped to a department sees that department only; anyone outside → 404
5. Advisory note shows the count and period with neutral wording and no ordering by it
6. HR board with 500 employees renders first content in under 2 s (recorded)
7. All five states; 360 px cards; keyboard
8. `npm run test`, `test:integration`, `lint`, `build` pass

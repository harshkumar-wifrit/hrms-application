# Employee Home

## Overview

Priya's success measure: "everything self-service on a phone in under three taps." The `/ess` placeholder from spec 08 (with spec 40's "Waiting on others" card) becomes the employee home the PRD describes: today's punch, leave balances, requests waiting on others, tasks and acknowledgements due, announcements and requested documents, in one column, each card appearing only when its module is on and the user may see it.

**Implements:** SSP-001, SSP-002 (on the home), §10 employee home wireframe, §10 screen inventory (employee dashboard widgets), §10 design rules 1 (inbox first), 2 (three taps for punch and apply leave) and 8 (honest states), §14 "dashboard first meaningful content under 2 s".
**Depends on:** 51, 58, 60, 40, 46, 64, 65, 36

## Requirements

### Cards, top to bottom (prototype `ess.html`; mobile-first, single column)

1. **Punch card** (51/52): today's status and explanation, the Punch in / Punch out button.
2. **Leave balances:** up to three chips (the most used types) opening the ledger (58); "Apply leave" (60).
3. **Waiting on others:** my pending requests with the current approver's name, the age and when it will escalate (SSP-002, spec 40's query).
4. **Due from me:** my open tasks (46) and policy acknowledgements (65), overdue first.
5. **Announcements** (64), unread first.
6. **Documents requested** (36's checklist items still outstanding).
7. **Latest payslip** — absent until Phase 3 (PAY-008); not a placeholder card.

- For users with approvals waiting on them, a "Waiting on me (n)" link to `/requests` sits at the top (inbox first).
- A card is **absent** when its module is off or the user lacks the permission — never an error or an empty frame.

### Data

- One `GET /api/ess/home` resolving everything from the **session user's employee** (never an id from the URL), returning only what the user may see. Each section is computed independently: a failing section returns its own error and the page shows that card's error with Retry while the rest render (design rule 8).

### Performance

- First meaningful content under 2 s on the seeded tenant (§14); measured and recorded for 76.

## Notes

- The mobile bottom bar (Home, Leave, Requests, Profile) and the installable app are spec 71.
- Module: `ess`.

## Testing

1. An employee punches in from the home with one tap, and reaches the leave form in at most three taps
2. `attendance` module off → no punch or leave cards and no errors; `ess` off → the module-locked state
3. "Waiting on others" shows the approver's name, the age and the escalation time
4. A forced failure in one section shows that card's error with Retry; the others render
5. The home JSON holds no other employee's data and no protected field
6. A manager sees "Waiting on me (n)" linking to `/requests`
7. 360 px with no horizontal scroll; keyboard; light/dark; all five states
8. First meaningful content < 2 s on seeded data (recorded)
9. `npm run test`, `test:integration`, `lint`, `build` pass

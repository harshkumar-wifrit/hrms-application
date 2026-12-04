# HR Dashboard

## Overview

The HR home the PRD's wireframe describes: four counters that each open a pre-filtered list, two charts, and a table of today's exceptions with an owner and a next action — "what needs my attention now" first, modules second. Each widget appears only when its module is on and the viewer may see its data, and every number states how it is calculated. Supersedes the HR half of paused spec 20.

**Implements:** §10 HR dashboard wireframe, §10 screen inventory (HR operations widgets: joiners and leavers this month, incomplete profiles, expiring documents, open requests by SLA, probations ending), §10 design rule 1, §14 "dashboard first meaningful content under 2 s", RPT-A1 and RPT-A3 (chart sources), RPT-003 (definitions on widgets), UF-K (partial: documents and probations in one list).
**Depends on:** 67, 68, 69, 36, 46, 47

## Requirements

### Layout (`/dashboard`, HR roles; scope-limited for an HR Executive)

- **Four counters**, each opening the matching pre-filtered list: joiners this month · leavers this month (exits, and accepted resignations with a last working day this month) · open requests past SLA · documents expiring in the reminder window.
- **Two charts:** headcount trend over 12 months (RPT-A1's definition) and absenteeism by department (RPT-A3). Built with Recharts (install pinned — listed as "planned" in the project's stack) following the repo's `dataviz` guidance: accessible names, values readable without colour, and a **data-table alternative** for each chart.
- **Today's exceptions** table: item, employee, owner, next action — missing punches, unreviewed punch flags, regularizations past SLA, documents expiring today, overdue onboarding tasks.
- **Widgets:** incomplete profiles (mandatory sections or documents missing — the §21 data-completeness measure) and probations ending in 30 days.
- Every widget shows its definition and last refresh on an info control (RPT-003 consistency).

### Behaviour

- A widget is absent when its module is off or the user lacks its permission; one widget's failure shows its own error with Retry.
- One aggregated request; first meaningful content under 2 s on a 500-employee tenant.

## Notes

- The tenant-admin and Organization Admin landing pages are unchanged unless they hold the HR permissions these widgets need.
- Module: none (each widget follows its own module).

## Testing

1. Each counter equals the length of the list it opens
2. An HR Executive's numbers cover their department only
3. `attendance` module off → the attendance widgets and the absenteeism chart are absent, the rest render
4. Charts have accessible names and a data-table alternative; keyboard reachable; meaning never by colour alone
5. First meaningful content < 2 s on the seeded 500-employee tenant (recorded)
6. A forced failure in one widget leaves the others working
7. All five states, 390px, light/dark
8. `npm run test`, `test:integration`, `lint`, `build` pass

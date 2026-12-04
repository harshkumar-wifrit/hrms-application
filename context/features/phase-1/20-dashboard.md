# Dashboard — Module-Aware Widgets

## Overview

The landing page for tenant staff: a two-week attendance trend, today's status breakdown, and a list of things HR should fix. Each widget is module-aware and scope-aware, and it ships last because it visualises data the earlier specs produce.

**Depends on:** 19

## Requirements

### Page (`/(dashboard)`)

Reference: `ui-prototype/dashboard.html`

- Greeting header with the user's name and today's date in tenant timezone
- Widget grid, responsive

### Widgets

| Widget | Needs module | Shows |
|---|---|---|
| **Attendance — last 2 weeks** | `attendance` | Stacked bar chart by status. Working days only — Sundays and holidays excluded |
| **Today by status** | `attendance` | Donut + counts, with an "as of HH:MM" timestamp |
| **Pending leave approvals** | `attendance` | Placeholder empty state — leave is deferred |
| **Needs attention** | — | Actionable problems (see below) |

A widget whose module is off is **not rendered at all** — the grid reflows, it does not leave a hole or a locked card.

### "Needs attention"

The operationally useful widget. Each row links to where it gets fixed:

- Unmapped device users → Devices & mapping (spec 17)
- Devices not seen in over 24 hours → Devices tab
- Days flagged with odd punch counts → Attendance register
- Employees with no attendance in the last 7 days
- Subscription expiring within 14 days → visible to `tenant_admin` only

### Scope

`manager` sees their team only, in every widget. Enforced server-side through the `team` scope, not by filtering in the browser.

### Charts

shadcn Charts (`ChartContainer` + Recharts), colours from `--chart-1..5`, following the mark spec: bars capped at 24px with rounded tops, 2px gaps between stacked segments, hairline gridlines with round-number ticks, hover/focus tooltips, and arrow-key navigation between points.

### Entry animation

GSAP is permitted here — and only here, plus the landing and onboarding pages. Animate the widget cards on entry via `useGSAP`, respecting `prefers-reduced-motion`.

## Notes

### Data-light by design

Every widget answers a question someone actually asks in the morning. Resist adding metrics because they are easy to compute — the prototype's four widgets were chosen deliberately.

### Empty is the normal first experience

A freshly onboarded tenant has no attendance at all. The dashboard's empty state should point at setup ("Let's set up your company"), not show zeroed-out charts that look broken.

### Performance

Widgets should not each issue their own heavy scan. Aggregate server-side and return one payload per widget, cached briefly if needed.

## Testing

1. As `hr` with a seeded month → all attendance widgets render with correct numbers, cross-checked against the register
2. The two-week chart excludes Sundays
3. "Today by status" counts match the register for today
4. Disable `attendance` → its three widgets disappear entirely and the grid reflows cleanly; "Needs attention" remains
5. As `manager` → every widget shows team-only figures; verify the API response contains no non-report data
6. Create an unmapped device user → it appears in "Needs attention" and links to the mapping tab
7. Set a device's `lastSeenAt` to 2 days ago → appears in "Needs attention"
8. Set a subscription to expire in 10 days → visible to `tenant_admin`, not to `hr`
9. A brand-new tenant with no data → setup-oriented empty state, not zeroed charts
10. Charts: hover tooltip works, arrow keys move between points, colours come from `--chart-*`
11. Enable "reduce motion" → no entry animation plays
12. Both themes render correctly
13. `npm run build` passes

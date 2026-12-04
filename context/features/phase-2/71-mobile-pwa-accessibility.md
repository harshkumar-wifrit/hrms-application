# Mobile Shell, Installable App and Accessibility Pass

## Overview

"Employees and managers work mostly on a phone." Every screen must work at 360 px with the same functions as the desktop, the app must be installable (the PRD chose a responsive web app installable as a PWA over native apps), a punch made without signal must not be lost, and the interface must meet WCAG 2.2 AA. This spec adds the mobile navigation, the PWA with an offline punch queue, the first end-to-end test suite for the top journeys, and the accessibility review the Phase 2 testing plan requires.

**Implements:** SSP-003, AC-07, §10 navigation model ("a bottom bar on mobile"), §10 design rules 2, 5 and 7, §14 frontend ("installable as a PWA") and accessibility ("WCAG 2.2 AA; usable from 360 px width; full keyboard operation"), A-4, §6.6 exception (offline punches — the client side), §17 test levels ("End-to-end: top user journeys (section 10) through the real UI"), §18 Phase 2 testing ("accessibility review, mobile usability tests").
**Depends on:** 66, 51, 60

## Requirements

### Mobile navigation

- Below the `md` breakpoint the sidebar becomes a **bottom bar**: Home, Leave, Requests, Profile (§10 wireframe) plus "More" for the rest of what the user's role can use. The desktop sidebar is unchanged. Items follow the same permission gating as the sidebar (spec 26a).

### Tables that adapt (design rule 5)

- Below 640 px every Phase 2 table renders as cards showing its two most important fields: attendance register, roster, punch review, requests, ledger, team calendar list, reports, tasks, announcements, policy hub, exits. The list is kept in this spec and checked by the 360 px test.

### Installable app and offline punches

- A web app manifest and icons; installable on Android and iOS browsers.
- A service worker caches **the app shell only** — never an API response containing personal data.
- **Offline punch queue:** a punch made offline is kept in IndexedDB with its idempotency key and capture time and sent when the connection returns; the card says "Queued — will sync when you're online". Spec 51 stores it with `offline_sync` for review. Retrying never creates a second punch.

### End-to-end suite

- Playwright (pinned devDependency) with `npm run test:e2e` against a seeded tenant: punch in and out, apply for leave, approve a leave from the inbox, open My attendance, regularize a day — each at desktop and at 360 × 740. Runs before merge for every spec from here on (§17: "every merge to the main branch").

### Accessibility pass

- Automated axe checks on every Phase 2 route in the e2e suite: no serious or critical violation.
- A manual keyboard and screen-reader review of the top journeys, recorded in `context/a11y-phase2.md` with findings fixed or logged with a reason: visible focus, labels on every field, contrast, status never by colour alone (one status vocabulary with icons).

### Mobile usability (timed)

- The §10 journeys timed on a phone viewport: leave application under 30 s, inbox approval median under 10 s. Results recorded for 76; misses get an issue and a plan.

## Notes

- Payslip view (AC-07's third task) arrives with Phase 3.

## Testing

1. **Given a phone with a 360 px wide screen, when an employee performs punch, leave application and payslip view, then each completes without horizontal scrolling** — punch and leave application now; payslip view in Phase 3
2. Offline: punch while offline → queued; reconnect → one row flagged `offline_sync`; reconnecting twice → still one row
3. The bottom bar shows only what the role can use; every item is keyboard reachable
4. axe: zero serious or critical violations on Phase 2 routes
5. The manifest is valid and the app installable (Lighthouse installability check); the service worker caches no API JSON
6. Journey timings recorded; leave application under 30 s on the phone viewport
7. Every table in the list renders as cards at 360 px
8. `npm run test`, `test:integration`, `test:e2e`, `lint`, `build` pass

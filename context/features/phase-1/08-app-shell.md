# App Shell — Layout & Module-Aware Navigation

## Overview

The dashboard layout every tenant screen renders inside: sidebar, topbar, mobile drawer, breadcrumbs. The menu is built **on the server** from the tenant's active modules and the user's role — a module a tenant hasn't subscribed to never appears at all.

**Depends on:** 05, 07

## Requirements

### Layout

Reference: `ui-prototype/assets/app.js` (`NAV`) and any dashboard page for the shell.

- Sidebar: brand, current user card (name, role, employee code), grouped nav, theme toggle, sign out
- Topbar on mobile with a hamburger opening a drawer
- Content area renders the active page
- Breadcrumb from the page's group + title

### Menu groups

| Group | Module gate | Items |
|---|---|---|
| Overview | — | Dashboard · My workspace (`ess`) |
| Core HR | `core_hr` | Employees · Departments & designations · Bulk import |
| Attendance & Leave | `attendance` | Attendance · Leave · Devices & mapping · Shifts & policies |
| Insights | `reports` | Reports |
| Administration | — | Company & users |

Items for screens not built yet (Bulk import, Leave, Shifts & policies, Reports, My workspace) render as **visibly disabled** with a "Coming soon" tooltip — not hidden, and not linking to a 404.

### Platform shell

`/admin/*` gets its own nav — Tenants · Devices · Invoices — and does **not** show any tenant menu group.

### Gating rules

- Built server-side from `tenant_modules` + session role. A disabled module's group **never appears** in the markup
- Role filtering per item, matching the `roles` arrays in the prototype's `NAV`
- Client-side hiding is cosmetic only — the server still enforces on every route (spec 05)

### Placeholder dashboard

A `/dashboard` page with the page header and an empty state. Real widgets are spec 20.

## Notes

### Server-built, not client-filtered

Do not ship the full menu and hide items in the browser. The markup for a module a tenant doesn't pay for should never reach their browser.

### Module changes take effect immediately

When Super Admin toggles a module (spec 10), the next page load reflects it — no cache to invalidate, no session to refresh. (Decision BO-1.)

### Dense business UI

Tables, forms, dashboards. One primary button per view. This is not a marketing surface.

## Testing

1. Sign in as `hr` → sidebar shows Overview, Core HR, Attendance & Leave, Insights
2. Sign in as `manager` → no Departments, no Bulk import, no Company & users
3. Sign in as `tenant_admin` → Company & users visible
4. Disable `reports` for the tenant in the database → reload → **Insights group is gone from the HTML**, not just hidden with CSS
5. Re-enable → it returns on next load, no re-login needed
6. Sign in as `super_admin` → platform nav only, zero tenant menu groups
7. Not-yet-built items appear disabled with a tooltip and are not clickable
8. Resize to mobile → hamburger opens the drawer; drawer closes on navigation
9. Theme toggle works and persists inside the shell
10. Breadcrumbs match the active page's group and title
11. `npm run build` passes

# HRMS UI prototype (reference only)

A static, no-build HTML prototype of the Modular HRMS UI. **It is a design reference, not production code.**
When you build a screen in the Next.js app, open the matching file here for layout, copy, states and role rules,
then build it with real shadcn/ui components. Don't copy these HTML/CSS classes into the app.

> **Naming note (spec 21):** the prototype still says `super_admin` / "Super Admin". In the app that role is now `platform_admin` / "Platform Admin". The prototype is left as-is on purpose.

- **Open it:** double-click `index.html`. It needs internet for the Geist font and lucide icons (CDN).
  Everything else is local.
- **Prototype bar** (dark pill at the bottom of each page) is only for review. It lets you:
  switch **role**, turn **tenant modules** on and off (the menu and page gates update), and preview
  **data / loading / empty / error** states. Settings are saved in `localStorage` under `hrms-proto:*`.

## Screen → route map

| File | Target route (`src/app/…`) | Module gate | Roles |
|---|---|---|---|
| `login.html` | `(auth)/login` | — | all |
| `dashboard.html` | `(dashboard)/page.tsx` | per widget | tenant_admin, hr, manager |
| `core-hr-employees.html` | `(dashboard)/core-hr/employees` | core_hr | tenant_admin, hr, manager (read-only, team) |
| `core-hr-employee-detail.html` | `(dashboard)/core-hr/employees/[id]` | core_hr | same as above |
| `core-hr-org.html` | `(dashboard)/core-hr/org` | core_hr | tenant_admin, hr |
| `core-hr-import.html` | `(dashboard)/core-hr/import` | core_hr | tenant_admin, hr |
| `attendance.html` | `(dashboard)/attendance` | attendance | tenant_admin, hr, manager (team, no corrections) |
| `leave.html` | `(dashboard)/attendance/leave` | attendance | tenant_admin, hr, manager |
| `attendance-devices.html` | `(dashboard)/attendance/devices` | attendance | tenant_admin, hr |
| `attendance-settings.html` | `(dashboard)/attendance/settings` | attendance | tenant_admin, hr |
| `reports.html` | `(dashboard)/reports` | reports | tenant_admin, hr, manager |
| `settings.html` | `(dashboard)/settings` | — | tenant_admin |
| `ess.html` | `(dashboard)/ess` | ess | every tenant role (own data only) |
| `admin-tenants.html` | `admin/tenants` | platform | super_admin |
| `admin-tenant-detail.html` | `admin/tenants/[id]` | platform | super_admin |
| `admin-devices.html` | `admin/devices` | platform | super_admin |
| `admin-invoices.html` | `admin/invoices` | platform | super_admin |
| `states.html` | — (component and state reference) | — | — |

Each HTML file starts with a comment that lists the route, data source and business rules for that screen.

## How the prototype pieces map to the real app

| Prototype | Real implementation |
|---|---|
| `NAV` in `assets/app.js` | Menu in `(dashboard)/layout.tsx`, built on the server from `tenant_modules` and the session role. Disabled modules never appear. |
| `guardPage()` states (module locked / 403 / Super Admin blocked) | What the user sees when `withTenant(handler, { module, permission })` denies access. The UI check is cosmetic; the server enforces it. |
| `data-roles="…"` on buttons | Hide actions the role can't perform. Always enforce on the server too. |
| `data-module-only="…"` | Hide widgets or links for modules that are off (for example, the Export button needs `reports`). |
| `.card`, `.btn`, `.badge`, `.table`, `<dialog>`, `.sheet`, `.tabs-list`, `.toast` | `Card`, `Button`, `Badge`, `Table` / DataTable (TanStack), `Dialog` / `AlertDialog`, `Sheet`, `Tabs`, `Sonner` |
| `data-chart` SVG (hand-rolled bar/line/donut with hover tooltips) | shadcn Charts (`ChartContainer` + Recharts). Use the same series → `--chart-n` colours, mark spec (rounded bar caps, 2px stack gaps, hairline grid) and hover/tooltip behaviour. |
| `<i data-lucide="x">` | `lucide-react` icon with the same name in PascalCase (`x` → `X`, `calendar-check` → `CalendarCheck`) |
| CSS tokens in `assets/styles.css` | shadcn tokens in `globals.css`. Names match. `--success / --warning / --info` (+ `-soft`) are app extensions to add. |

## UI rules shown here (from project-overview §7)

- Dense business UI: tables, forms, dashboards. One primary button per view.
- Every list and dashboard has **loading, empty, error, module-locked and 403** states (see `states.html`).
- **Status colours are fixed:** present = success, late or half day = warning, absent = destructive, leave = info.
  Subscription and device statuses follow the same scheme.
- Short forms (4 fields or fewer) and confirmations use a **Dialog**. Long create/edit forms use a **Sheet** from the right.
  Destructive actions use a confirm **AlertDialog** and require a reason where the record is audited.
- Every successful change shows a **toast**. Audited actions mention the audit log.
- **Times are shown in the tenant's timezone** (Asia/Kolkata in samples). Shifts that cross midnight show `+1`.
- **ESS is mobile-first:** one column, max 560px wide, large check-in button.
- **Raw punches are read-only** in the UI. Corrections edit only the final attendance record and need a reason.
- **Super Admin never sees tenant HR data.** The platform console shows counts, modules, devices and invoices only.
- **GSAP is not used in this prototype.** In the real app it's allowed only for the landing page, onboarding and dashboard entry animations.
- Supports **light and dark** themes (toggle in the top bar), keyboard focus rings and `prefers-reduced-motion`.
- **Charts:** bars are capped at 24px with rounded tops, stacked segments keep a 2px gap, gridlines are solid hairlines
  with round-number ticks, only the latest point is direct-labelled, and every chart has a hover/focus tooltip plus
  keyboard (arrow-key) navigation between points. Chart colours were checked with a colour-blindness palette validator —
  see the comment above `--chart-1..4` in `assets/styles.css` before changing them.

## Open items reflected in the UI

- **D1 (pricing basis):** the tenant subscription form keeps a *Billing basis* field but calculates no prices.
- **RBAC matrix** (`settings.html` → Roles & permissions) is a **draft for Phase 0 sign-off**. The source of truth will be `src/lib/rbac.ts`.
- Sample data (Acme Textiles, names, device SNs) is fictional. All in-prototype dates assume **today is Friday, 25 September 2026** — check `dashboard.html`'s header if you add new sample dates, so weekdays stay consistent.

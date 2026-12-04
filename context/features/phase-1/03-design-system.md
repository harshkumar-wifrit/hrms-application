# Design System — Tokens, Components & States

## Overview

Set up shadcn/ui, port the prototype's design tokens into Tailwind v4, and build the five required page states as reusable components. Every later screen depends on this, so it comes before any feature UI.

**Depends on:** 01

## Requirements

### shadcn/ui

- `npx shadcn@latest init`
- Install the components the app actually needs: Button, Card, Badge, Table, Dialog, AlertDialog, Sheet, Tabs, Input, Select, DropdownMenu, Avatar, Tooltip, Sonner (toast), Skeleton
- `lucide-react` for icons

### Theme tokens

- Port tokens from `ui-prototype/assets/styles.css` into `globals.css` under `@theme` — **names match**, so prototype markup maps predictably
- Add our extensions to the stock shadcn set: `--success`, `--warning`, `--info`, each with a `-soft` variant
- Light and dark themes both complete
- Theme toggle component, persisted, defaults to system preference

### Status colour helper

A single helper that maps a status to its token, so no screen ever picks colours by hand:

| Meaning | Token |
|---|---|
| Present | `success` |
| Late / half day | `warning` |
| Absent | `destructive` |
| Leave | `info` |

Subscription and device statuses use the same mapping.

### The five state components

Reusable, used by every list and dashboard from here on:

- `<LoadingState />` — skeleton rows/cards
- `<EmptyState />` — icon, message, optional primary action
- `<ErrorState />` — message + retry
- `<ModuleLockedState />` — "Your company has not subscribed to this module, or the subscription has expired. Contact your administrator to enable it."
- `<ForbiddenState />` — 403 for role denial, and the Super Admin variant: "Super Admins manage tenants, modules and devices from the platform console. Tenant HR records are not visible here."

### Kitchen-sink page

A dev-only route rendering every component and all five states, in both themes. Delete it or gate it before production.

## Notes

### Tailwind v4 is CSS-first

No `tailwind.config.js`. Tokens live in `globals.css` under `@theme`. Do not add a v3-style config file.

### The prototype is a reference, not a source

Read `ui-prototype/states.html` and `assets/styles.css` for what things should look like — then build with real shadcn components. **Never copy prototype HTML or CSS classes into the app.** (Guardrail 13.)

### Chart colours

`--chart-1..5` were validated against a colour-blindness palette. Read the comment above them in `assets/styles.css` before changing any value.

### Accessibility

Keyboard focus rings visible on every interactive element. Respect `prefers-reduced-motion`.

## Testing

1. Open the kitchen-sink page — every component renders
2. Toggle theme — all five states and every component are correct in light *and* dark
3. Reload after toggling — theme persists
4. Tab through the page — focus ring visible on every interactive element
5. Enable "reduce motion" in OS settings — no animations play
6. Confirm status colours come from the helper, not hardcoded classes (grep for hardcoded colour utilities on status badges)
7. `npm run build` passes

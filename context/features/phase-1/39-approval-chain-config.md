# Approval Chain Configuration (Basic Builder) and Preview

## Overview

The PRD's HR admin "defines that expense claims above a threshold need finance approval after the manager" **without a code release**. This spec is the basic form-based chain editor (HRO-003 "basic form in P1"; the visual studio is P3) and the safeguard the PRD calls for: **preview which path a sample request would take before publishing**, and alert when a step has nobody eligible.

**Implements:** HRO-003 (basic), APR-001 `[Config]`, UF-H safeguards (preview, no-eligible-approver alert), OBJ-2, OBJ-4.
**Depends on:** 38

## Requirements

### Screen (`/settings/approvals`, permission `approval:configure`; `super_admin`, `hr_admin`)

- List of request types the tenant can configure (those with a registered source type: `profile_change` in Phase 1; leave, expense, regularization, resignation appear when their modules register) with the active chain, version, and effective date.
- **Edit chain:** an ordered list of steps; each step picks *who* (reporting manager / department head / a role / a named user), an optional **condition** (field, operator, value — the field list comes from the request type's declared payload fields), and an SLA in hours. Add / remove / reorder steps.
- Saving creates a **new draft version** (spec 33 pattern) with a required change reason; publishing sets the effective date. Requests already in flight keep their snapshot (spec 37).
- **Preview** (required before publish): pick a **sample requester** and sample payload values; the server returns the **resolved path** — each step, the person it would route to *today*, which conditions matched, the SLA — and flags problems: a step with no eligible approver, a requester who would approve their own request, a role nobody holds, an unreachable condition, a chain longer than a configured sane limit. Preview writes nothing and sends nothing.
- **Publish is blocked** while the preview has blocking problems (no eligible approver), and a warning is shown for non-blocking ones.
- Version history per type with who/why, and **rollback = publish an older config as a new version** (no edits in place).

### Alerts

- A published chain with a step that later loses its approver (the role emptied) raises the HR alert from spec 38 and shows a banner on this screen; the dashboard counter arrives with spec 20-style dashboards later.

### API

- `GET /api/approvals/chains`, `GET /api/approvals/chains/:type`, `POST /api/approvals/chains/:type/draft`, `POST /…/preview`, `POST /…/publish`; Zod schemas in `packages/shared` shared with the form.

## Notes

- Conditions are deliberately small (one comparator per step). A richer rule language belongs to the Automation Studio (P3) and must not be started here.
- The form must make the common case ("manager, then HR above ₹X") a few clicks and render well on mobile (stacked step cards).

## Testing

1. Build "manager → finance if amount > 50,000"; preview with amount 60,000 shows both steps with names; with 10,000 shows only the manager
2. Preview where the finance role is empty → blocking "no eligible approver", publish disabled
3. Preview flags a self-approval path and a long chain
4. Publish creates version N+1 with the reason and effective date; in-flight request keeps the old snapshot; a new request uses the new chain
5. Rollback publishes the old config as a new version; nothing is edited in place
6. Preview creates no request, writes no audit row and sends no notification
7. Non-configurers (manager/employee) → 403; tenant B's chains → 404
8. All five states; 390px step editor usable; keyboard-reorderable steps
9. `npm run test`, `test:integration`, `lint`, `build` pass

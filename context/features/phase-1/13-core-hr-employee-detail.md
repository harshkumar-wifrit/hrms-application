# Core HR — Employee Detail

## Overview

The single employee view: a profile header with tabs. Increment 1 ships the Overview, Job and Audit tabs; the Documents, Attendance and Leave tabs arrive with their own modules.

**Depends on:** 12

## Requirements

### Page (`/(dashboard)/core-hr/employees/[id]`)

Reference: `ui-prototype/core-hr-employee-detail.html`

- Header card: avatar/initials, name, status badge, designation · department · employee code, contact row (email, phone, joined date)
- Edit button opening the same Sheet form as spec 12
- Tabs below the header

### The tenant-scoped lookup rule

The record is fetched by **id AND session `tenantId`**. An id belonging to another tenant returns **404 — not 403**. We do not confirm that the id exists somewhere else. (Guardrail 4.)

### Tabs in this spec

| Tab | Contents |
|---|---|
| **Overview** | Personal and contact details, reporting manager, tenure |
| **Job** | Department, designation, joined date, status, employment history if present |
| **Audit** | This employee's `audit_logs` entries — when, who, action, diff |

### Tabs deferred

**Documents** (S3 presigned upload/download), **Attendance** (needs the `attendance` module), **Leave**. Render them as disabled tabs with a "Coming soon" note, so the shape of the page is right from the start.

### Role behaviour

- `tenant_admin`, `hr` — view any employee, edit
- `manager` — view direct and indirect reports only, read-only
- `employee` — no access here (their own view is ESS, deferred)

## Notes

### Why the Audit tab ships now

Spec 06 built the audit infrastructure and spec 12 started writing employee audit rows. Surfacing them here makes the audit trail real and testable early, rather than a table nobody has ever looked at.

### Avatar

Use the employee's initials. There is no photo upload in Increment 1.

## Testing

1. As `hr`, open an employee → header and all three active tabs render correctly
2. Edit from the detail page → changes reflected, audit row appears in the Audit tab
3. **Cross-tenant test:** take a valid employee id from Tenant B, open it while signed into Tenant A → **404 page**, not 403, not a crash
4. As `manager`, open one of their reports → loads read-only, no Edit button
5. As `manager`, open a non-report's id → 404
6. Deferred tabs are visibly disabled and not clickable
7. Audit tab shows entries oldest-to-newest with readable diffs
8. An employee with no audit history → empty state, not a broken table
9. Loading and error states render
10. Disable `core_hr` → module-locked state
11. `npm run build` passes

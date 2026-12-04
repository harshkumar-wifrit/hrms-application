# Tenant Settings — Company, Users, Roles, Subscription, Audit

## Overview

The Tenant Admin's own administration screen. Five tabs: company profile, user accounts, the read-only permission matrix, a read-only view of their subscription, and the tenant's audit log.

**Depends on:** 12

## Requirements

### Page (`/(dashboard)/settings`) — `tenant_admin` only

Reference: `ui-prototype/settings.html`

### Tab 1 — Company

- Company name, timezone, address, contact
- Timezone change affects how all times display across the app (stored UTC, rendered in tenant timezone)
- Audited

### Tab 2 — Users

The login accounts, which are distinct from employee records.

- Table: user, role, linked employee, last sign-in, status
- **Invite user:** name, email, role, optional linked employee → creates a `User` with status `invited`
- Change a user's role (audited)
- Disable a user → **revokes all their refresh tokens immediately** (spec 04)
- Resend invite button for `invited` users — no-op placeholder until invite emails exist
- A Tenant Admin cannot disable or demote themselves

### Tab 3 — Roles & permissions

- Renders the matrix from `src/lib/rbac.ts` — **read-only** in MVP
- Five roles are fixed; there is no role creation or permission editing
- Label it clearly as read-only so it doesn't look broken

### Tab 4 — Subscription

- Read-only view of the tenant's own `tenant_modules`: module, status, valid until, seats used / limit
- No editing — only Super Admin changes subscriptions (spec 10)
- No prices shown to the tenant in Increment 1 (billing is manual and off-platform)

### Tab 5 — Audit log

- Paginated tenant audit log: when, who, action, record, diff
- Filter by actor, action and date range
- Tenant-scoped only — never platform rows

## Notes

### Users vs employees

A `User` is a login. An `Employee` is an HR record. Most users link to an employee, but not all must (an external accountant might have a login and no employee record). Keep the concepts separate in the UI copy.

### Disabling a user must kill live sessions

This is the reason refresh tokens are stored server-side. Disabling that only prevents future logins, while an existing session keeps working, is a security bug — test it explicitly.

### Roles tab is a draft made real

The matrix was a draft in the prototype pending Phase 0 sign-off. It is now generated from `rbac.ts`, so the screen can never drift from what the server enforces.

## Testing

1. As `tenant_admin` → all five tabs render; as `hr` → 403 on the whole page
2. Change company timezone → a known attendance time renders shifted correctly
3. Invite a user → row appears with status `invited` and no last sign-in
4. Change a user's role → audit row with `from`/`to`; that user's next request reflects the new role
5. **Session-kill test:** sign in as that user in another browser, then disable them → their next request fails and they are pushed to `/login`
6. Try to disable your own Tenant Admin account → blocked with a clear message
7. Roles tab matches `rbac.ts` exactly — change a value in the file and confirm the UI follows
8. Subscription tab matches what Super Admin set in spec 10, with no edit controls
9. Audit tab shows only this tenant's rows — verify no Tenant B and no platform rows appear
10. Audit filters work
11. `npm run build` passes

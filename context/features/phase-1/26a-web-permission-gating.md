# Web Gating by Granted Permissions

## Overview

Since spec 25 the API decides what a user may do from the roles they hold (`UserRole` → `RoleGrant`, resolved per request). The web app still decides what to *show* from `User.role`, the primary role label, which has only four values. The two disagree for anyone whose roles are not one of the old four:

- An Organization Admin (label `hr`) may assign roles through the API, but `/settings` gates on `tenant_admin`, so they get the forbidden page.
- An Auditor or a department-scoped HR Executive (label `employee`) may read the employee directory through the API, but the menu and the page never show it.

This spec makes the web read the same thing the API reads. `GET /api/auth/me` returns the user's effective permissions, and every menu item, page guard, button and the post-login landing page is decided from them. `User.role` stays only as the label shown under the user's name. The API remains the only real enforcement; the web checks are what to show.

Numbered 26a because it must land before 27 (field protection adds grants that would otherwise be invisible in the UI too) and renumbering 27–42 would break references across the docs.

**Implements:** PLT-004 (the UI side of role-based access), MGR-003 (a scoped user sees their reach in the UI), closes the `todos.md` item "The web still gates pages and menus on the primary role".
**Depends on:** 25, 26

## Requirements

### Session carries permissions

- `GET /api/auth/me` adds `permissions: Record<Permission, PermissionScope>` — the widest scope per permission, exactly what `can(access, permission)` returns, from the same `loadAccess` / `buildAccess` that `withTenant` runs. Only permissions above `none` are listed. Target ids (entity/branch/department) are not sent; the web never needs them, the API applies them.
- Resolved inside the tenant context (`runWithTenantContext` + `tenantTransaction`), not through `platformPrisma`, so row-level security applies to the role reads like every other tenant read.
- `platform_admin` gets `permissions: {}`; the platform console keeps its own guard (`withPlatformAdmin` / `requirePlatformSession`), unchanged.
- `Session` / `SessionUser` in `packages/shared` gain the field; `PermissionKey` (the list of keys) moves to `packages/shared` so the web can type it. `apps/api/src/lib/rbac.ts` stays the source of the list and imports it, or a unit test asserts both lists are identical — no second hand-written list that can drift.

### One helper in the web

- `apps/web/src/lib/access.ts`: `can(session, permission)` → scope, `hasPermission(session, permission)` → boolean, `reachesOthers(session, permission)` → scope wider than `self` (what a directory page needs), `hasAny(session, permissions[])`.
- Every gate below uses it. `READ_ROLES`, `WRITE_ROLES`, `ALLOWED_ROLES`, `TENANT_STAFF`, `ALL_TENANT` and `NavItem.roles` are deleted. After this spec, `session.user.role` appears only in the sidebar label, the platform/tenant split (`role === platform_admin`) and the main-role select.

### Menu

`NavItem.roles` becomes `NavItem.visibleWhen: (session) => boolean`, built from the helper. `visibleNavGroups(groups, session)` keeps filtering on the server and keeps module gating as today.

| Item | Visible when |
|---|---|
| Dashboard | any permission wider than `self` (the staff home; replaces `TENANT_STAFF`) |
| My workspace | everyone in a tenant (module `ess` as today) |
| Employees | `employee:read` wider than `self` |
| Organization | `org:manage` |
| Bulk import | `employee:import` |
| Attendance | `attendance:read` wider than `self` |
| Leave | `leave:approve` |
| Devices & mapping | `device:map-users` |
| Shifts & policies | `leave:policy` |
| Reports | `report:view` |
| Company & users | `settings:manage` or `role:assign` or `role:manage` |

### Pages and buttons

| Page | Opens when | Inside |
|---|---|---|
| `/core-hr/employees`, `/core-hr/employees/[id]` | `employee:read` wider than `self` | Add/Edit when `employee:write` is not `none` |
| `/core-hr/org` | `org:manage` | — |
| `/settings` | `settings:manage`, `role:assign` or `role:manage` | tabs below |
| `/settings/access-review` | `role:manage` | — |
| `/dashboard` | any permission wider than `self` | — |

Settings tabs: **Company**, **Subscription**, **Audit log** need `settings:manage`. **Users** needs `settings:manage` or `role:assign`; inside it Invite and Disable need `settings:manage`, Manage roles needs `role:assign`, and the main-role select needs `settings:manage` (its route). **Roles & permissions** needs `role:manage`. The first visible tab opens by default.

An Organization Admin therefore opens `/settings` on the Users tab and can manage roles, but cannot invite, disable, edit the company or see the Roles tab.

### API change the Users tab needs

- `GET /api/settings/users` is `settings:manage` today, so an Organization Admin cannot list the people they are meant to assign roles to. `withTenant`'s `permission` option accepts a list meaning "any of"; this route takes `["settings:manage", "role:assign"]`. Every other route keeps its single permission. The route manifest's `permission` field and the permission-matrix test learn the list form.
- `GET /api/settings/users/employee-options` and the user writes stay `settings:manage`.

### Landing page

`landingFor(session)` replaces `landingFor(role)`: platform admin → `/admin/tenants`; any permission wider than `self` → `/dashboard`; otherwise → `/ess`. A safe `?next=` still wins.

### Freshness

- A role change already applies to the API on the next request. The web reads `/me` on every server render, so menus and guards follow on the next page load, without signing in again. Client components that were rendered before the change keep showing the old buttons until the next load; the API refuses anything they no longer may do, and the existing error handling shows that message.
- No caching of `/me` in the web beyond a single render.

## Out of scope

- What `User.role` means long term. The main-role select in Manage roles still swaps the matching template (spec 26 decision 12). Whether it becomes a pure display label, or disappears, is a separate decision.
- Showing a user's role names in the sidebar instead of the label.
- Field-level hiding (spec 27).

## Notes

- Web checks are cosmetic; every route is still guarded by `withTenant`. A test must show that hiding something in the web is never the only protection (the API returns 403 for the same user).
- Keep the forbidden state for a page opened by URL without the permission (`ForbiddenState variant="role"`), and the module-locked state where it applies today.
- The demo login `orgadmin@acmetextiles.in` (Organization Admin only, created in the dev database during spec 26) is the reference user for the walkthrough.

## Testing

1. `/me` for each of the 13 templates returns exactly the permissions and widest scopes `resolveAccess` gives that user (integration, generated from `role-templates.ts`)
2. `/me` for a user with two roles returns the union; for a user with no roles, `{}`; for a platform admin, `{}`
3. Organization Admin: sees "Company & users", `/settings` opens on Users, Manage roles works, Invite/Disable and the Company, Roles, Subscription, Audit tabs are absent; `/settings/access-review` shows the forbidden state
4. Auditor (label `employee`): sees Employees, read-only (no Add/Edit); lands on `/dashboard`
5. HR Executive scoped to one department (label `employee`): sees Employees with Add/Edit; the list holds only that department (API, unchanged)
6. Employee: sees only My workspace; `/core-hr/employees`, `/core-hr/org`, `/settings` show the forbidden state; lands on `/ess`
7. Super Admin, HR Admin, Manager: menus, pages and landing exactly as before this spec (regression)
8. A role assigned or revoked while the user is signed in shows up in their menu on the next page load, with no sign-in
9. Suspending a module still hides its group and shows the locked state
10. Every item hidden in the web is also refused by the API for that user (403), checked for each row of the two tables above
11. `GET /api/settings/users` with `role:assign` only → 200; with neither permission → 403; another tenant's users never appear
12. No gate in `apps/web` reads `session.user.role` except the label, the platform split and the main-role select (a unit test or lint check that fails on a new one)
13. Light/dark, 390px, all five states; `npm run test`, `test:integration`, `lint`, `build` pass

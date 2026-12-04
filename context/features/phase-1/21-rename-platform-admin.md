# Rename `super_admin` → `platform_admin`

## Overview

The PRD's "Super Admin" is a role **inside a customer's company** (it sets up roles and org structure there). Ours is the opposite: the vendor's platform operator who never sees tenant HR data. One name for two meanings would confuse code, docs and users, so ours becomes `platform_admin` before the PRD's roles are added (decision PRD-2).

This spec is a pure rename. No behaviour changes, and the PRD's tenant-side "Super Admin" is **not** added here — that arrives with the 13-role spec.

**Implements:** none directly (clears the way for PLT-004). **Depends on:** — (all of 01–15 are merged)

## Requirements

### Rename map

| Where | From | To |
|---|---|---|
| Postgres enum `Role` value | `super_admin` | `platform_admin` |
| `packages/shared` `Role` constant | `Role.SuperAdmin` | `Role.PlatformAdmin` |
| `ROLE_LABELS` / sidebar role label | "Super Admin" | "Platform Admin" |
| `rbac.ts` matrix row, comments, `describePermissionMatrix` filter | `SuperAdmin` | `PlatformAdmin` |
| `withPlatformAdmin` check and 403 message | "Super Admin access required" | "Platform Admin access required" |
| `withTenant` 403 message | "Super Admin accounts cannot access tenant routes" | "Platform Admin accounts cannot access tenant routes" |
| Web: `login-form` landing map, `(dashboard)/layout`, `admin/layout`, `require-session`, `nav-config` (3 items), `forbidden-state` copy, kitchen-sink section title | `Role.SuperAdmin` / "Super Admin" | `Role.PlatformAdmin` / "Platform Admin" |
| Seed: function, env vars | `seedSuperAdmin`, `SEED_SUPER_ADMIN_EMAIL/PASSWORD` | `seedPlatformAdmin`, `SEED_PLATFORM_ADMIN_EMAIL/PASSWORD` (also in `.env.example`) |
| Comments in `schema.prisma`, `tenants/service.ts`, `subscription-tab.tsx`, `shared/index.ts` | "super_admin" / "Super Admin" | "platform_admin" / "Platform Admin" |

Route paths (`/admin/*`), `withPlatformAdmin`, and the `PlatformAdmin`-style names already in use stay as they are.

### Migration

- Create with `prisma migrate dev --create-only`, then **replace the generated SQL**. Prisma would otherwise drop and recreate the enum; the correct statement keeps every row:
  ```sql
  ALTER TYPE "Role" RENAME VALUE 'super_admin' TO 'platform_admin';
  ```
- Existing platform-admin rows change value in place. No data is rewritten by the app.
- Run `prisma generate` so `apps/api/src/generated/prisma` matches.

### Sessions already issued

- Refresh tokens keep working: the role is read from the database when a refresh issues a new access token.
- An access token minted before the deploy still says `super_admin` and will be refused by `withPlatformAdmin` until it expires (≤ 15 min) or refreshes. That is acceptable; `api-client` refreshes on 401. Do not add a compatibility alias for the old value.

### Documents to update in the same commit

`CLAUDE.md`, `context/project-overview.md` (§2.1, §2.2, §3, §9, §10, §11, §12), `context/coding-standards.md`, `context/todos.md` wording where it names the role. **Leave historical records alone:** shipped specs 01–15, `decisions-made.md` entries for specs 09–15, `current-feature.md` history, and `context/references/ui-prototype/*` (design reference; note the rename in `ui-prototype/README.md` if it lists roles). Add a `decisions-made.md` entry recording the rename and that the PRD's "Super Admin" is a different, tenant-side role.

### Not in scope

- Any new role, scope or permission.
- Renaming `/admin` routes or the "platform console".
- Touching `apps/api/dist` (build output).

## Notes

### Why before the 13 roles

Once the PRD's tenant-side `super_admin` exists, an enum value with that name would either clash or silently mean the wrong thing in `withPlatformAdmin`. Renaming first means the guard path (`platform_admin`) and the tenant role namespace can never overlap.

### Local setup

`.env` is not committed. After merging, rename `SEED_SUPER_ADMIN_*` to `SEED_PLATFORM_ADMIN_*` in your own `.env`, or `npm run db:seed` will fail with the missing-variable error.

## Testing

1. `grep -rI "super_admin\|SuperAdmin\|Super Admin"` over `apps/*/src`, `packages`, `prisma/schema.prisma`, `prisma/seed.ts` returns nothing (migration history and shipped specs excluded)
2. Migration applies to a database containing a platform-admin user: the user still exists, now with role `platform_admin`, and can sign in
3. Platform admin signs in → lands on `/admin/tenants`; tenants, tenant detail and devices all load
4. `tenant_admin` hitting any `/admin/*` route → 403, message says Platform Admin
5. Platform admin hitting any tenant route → 403 with the new message
6. Sidebar shows "Platform Admin" for that user; tenant roles are unchanged
7. A token issued before the rename is refused with 403 on a platform route, then works after a refresh (log in, run the migration, wait or force a 401)
8. `describePermissionMatrix()` still lists the four tenant roles and leaves the platform role out
9. `npm run db:seed` creates the platform admin from `SEED_PLATFORM_ADMIN_*` and is idempotent
10. `npm run test`, `npm run lint` and `npm run build` pass for all workspaces

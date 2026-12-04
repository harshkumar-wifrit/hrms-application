import type { PermissionKey, PermissionScope, Session } from "@hrms/shared";

// The one place the web asks "may this user see/do X" (spec 26a). Mirrors the API's `can`/`hasPermission`
// in `apps/api/src/lib/access/rbac.ts`, reading the same `permissions` field `/me` already resolved — these checks
// are cosmetic (what to show), never enforcement (the API gates every route itself; see spec Notes).

/** The widest scope the session's permissions give `permission`, or "none". */
export function can(session: Session, permission: PermissionKey): PermissionScope {
  return session.user.permissions[permission] ?? "none";
}

/** Yes/no: does the session hold `permission` at all? */
export function hasPermission(session: Session, permission: PermissionKey): boolean {
  return can(session, permission) !== "none";
}

/**
 * Does the session reach beyond its own record for `permission` — what a directory page needs
 * (an "own record only" `self` scope can't list other people). With no `permission`, asks the broader
 * question "does the session reach beyond itself for *anything*" — the staff-vs-employee split that
 * gates the Dashboard and the post-login landing page (replaces the old `TENANT_STAFF` role list).
 */
export function reachesOthers(session: Session, permission?: PermissionKey): boolean {
  const widerThanSelf = (scope: PermissionScope | undefined) => scope !== undefined && scope !== "none" && scope !== "self";

  if (permission) return widerThanSelf(can(session, permission));
  return Object.values(session.user.permissions).some(widerThanSelf);
}

/** Does the session hold any one of these permissions (at any scope above `none`)? */
export function hasAny(session: Session, permissions: PermissionKey[]): boolean {
  return permissions.some((permission) => hasPermission(session, permission));
}

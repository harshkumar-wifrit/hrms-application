// What a route's guard enforces, attached to the guard's handler so the API description (spec 43) can be
// checked against it. The tag is read by tests and by nothing at request time: tagging changes no behaviour.
import type { RequestHandler } from "express";
import type { ModuleCode } from "@hrms/shared";
import type { Permission } from "./access/rbac.js";

export type RouteGuard =
  /** No session needed: login, refresh, logout, and the health checks. */
  | { kind: "public" }
  /** Any signed-in user, platform or tenant — `requireAuth`, no module or permission. */
  | { kind: "session" }
  /** `withPlatformAdmin`. */
  | { kind: "platform" }
  /** `withTenant`: session → module (when named) → permission (any of, when a list). */
  | { kind: "tenant"; module?: ModuleCode; permission: Permission | Permission[]; preJoining?: "allow" }
  /** `withTenantSession`: a live tenant session, no module or permission — the route returns only the caller's own data. */
  | { kind: "tenant-session"; preJoining?: "allow" };

const GUARD = Symbol.for("hrms.routeGuard");

export const tagGuard = <T extends (...args: never[]) => unknown>(handler: T, guard: RouteGuard): T => {
  Object.defineProperty(handler, GUARD, { value: guard, enumerable: false });
  return handler;
};

/** The guard a handler was tagged with, or undefined when it is not a guard. */
export const guardOf = (handler: unknown): RouteGuard | undefined =>
  typeof handler === "function" ? ((handler as unknown as Record<symbol, RouteGuard | undefined>)[GUARD]) : undefined;

/** The guard of a route: the one tagged handler in its stack, or `public` when none is. */
export const routeGuardOf = (handlers: readonly RequestHandler[] | readonly unknown[]): RouteGuard => {
  for (const handler of handlers) {
    const guard = guardOf(handler);
    if (guard) return guard;
  }
  return { kind: "public" };
};

const permissionList = (permission: Permission | Permission[]): Permission[] =>
  (Array.isArray(permission) ? [...permission] : [permission]).sort();

/** True when two guards enforce the same thing. A permission list is "any of", so its order does not matter. */
export const guardsEqual = (a: RouteGuard, b: RouteGuard): boolean => {
  if (a.kind !== b.kind) return false;
  if (a.kind !== "tenant" || b.kind !== "tenant") return true;
  return (
    (a.module ?? null) === (b.module ?? null) &&
    JSON.stringify(permissionList(a.permission)) === JSON.stringify(permissionList(b.permission))
  );
};

/** The sentence every operation's description starts with. Roles are never named: access is the union of a tenant's grants. */
export const describeGuard = (guard: RouteGuard): string => {
  switch (guard.kind) {
    case "public":
      return "Public — no session needed.";
    case "session":
      return "Any signed-in user.";
    case "platform":
      return "Platform admin only.";
    case "tenant-session":
      return "Tenant route · any signed-in user of the tenant · the caller's own data only.";
    case "tenant": {
      const permissions = permissionList(guard.permission);
      const permission = permissions.length === 1 ? `permission \`${permissions[0]}\`` : `any of permissions ${permissions.map((p) => `\`${p}\``).join(", ")}`;
      return `Tenant route · ${guard.module ? `module \`${guard.module}\`` : "no module"} · ${permission}.`;
    }
  }
};

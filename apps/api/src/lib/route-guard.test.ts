import type { RequestHandler } from "express";
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN ??= "http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
});

import { requireAuth } from "../middleware/require-auth.js";
import { withPlatformAdmin } from "../middleware/with-platform-admin.js";
import { withTenant, withTenantSession } from "../middleware/with-tenant.js";
import { describeGuard, guardOf, guardsEqual, routeGuardOf } from "./route-guard.js";

const handler: RequestHandler = (_req, res) => {
  res.end();
};

describe("guards tag the handler they return (spec 43)", () => {
  it("withTenant records its module and permission", () => {
    expect(guardOf(withTenant(handler, { module: "core_hr", permission: "org:manage" }))).toEqual({
      kind: "tenant",
      module: "core_hr",
      permission: "org:manage",
    });
  });

  it("withTenant records a module-less route and a permission list as given", () => {
    expect(guardOf(withTenant(handler, { permission: ["settings:manage", "role:assign"] }))).toEqual({
      kind: "tenant",
      permission: ["settings:manage", "role:assign"],
    });
  });

  it("withPlatformAdmin and requireAuth record theirs", () => {
    expect(guardOf(withPlatformAdmin(handler))).toEqual({ kind: "platform" });
    expect(guardOf(requireAuth)).toEqual({ kind: "session" });
  });

  it("tagging changes nothing about what the handler does: it is still a three-argument middleware", () => {
    expect(withTenant(handler, { permission: "org:manage" })).toHaveLength(3);
    expect(withPlatformAdmin(handler)).toHaveLength(3);
  });

  it("a route with no guard in its stack is public", () => {
    const limiter: RequestHandler = (_req, _res, next) => next();
    expect(routeGuardOf([limiter, handler])).toEqual({ kind: "public" });
    expect(routeGuardOf([limiter, withPlatformAdmin(handler)])).toEqual({ kind: "platform" });
  });
});

describe("guardsEqual", () => {
  it("treats a permission list as unordered, since it means any-of", () => {
    expect(
      guardsEqual(
        { kind: "tenant", permission: ["settings:manage", "role:assign"] },
        { kind: "tenant", permission: ["role:assign", "settings:manage"] },
      ),
    ).toBe(true);
  });

  it("tells a different permission, module or kind apart", () => {
    const base = { kind: "tenant", module: "core_hr", permission: "org:manage" } as const;
    expect(guardsEqual(base, { ...base, permission: "employee:read" })).toBe(false);
    expect(guardsEqual(base, { ...base, module: "attendance" })).toBe(false);
    expect(guardsEqual(base, { kind: "tenant", permission: "org:manage" })).toBe(false);
    expect(guardsEqual(base, { kind: "platform" })).toBe(false);
    expect(guardsEqual({ kind: "public" }, { kind: "session" })).toBe(false);
  });

  it("does not equate a single permission with a list of two", () => {
    expect(guardsEqual({ kind: "tenant", permission: "role:assign" }, { kind: "tenant", permission: ["role:assign", "settings:manage"] })).toBe(false);
  });
});

describe("describeGuard", () => {
  it("names the permission, never a role", () => {
    expect(describeGuard({ kind: "platform" })).toBe("Platform admin only.");
    expect(describeGuard({ kind: "session" })).toBe("Any signed-in user.");
    expect(describeGuard({ kind: "public" })).toBe("Public — no session needed.");
    expect(describeGuard({ kind: "tenant", module: "core_hr", permission: "org:manage" })).toBe(
      "Tenant route · module `core_hr` · permission `org:manage`.",
    );
    expect(describeGuard({ kind: "tenant", permission: ["settings:manage", "role:assign"] })).toBe(
      "Tenant route · no module · any of permissions `role:assign`, `settings:manage`.",
    );
  });
});

describe("the tenant-session guard (spec 30)", () => {
  it("withTenantSession records that it has no module and no permission", () => {
    expect(guardOf(withTenantSession(handler))).toEqual({ kind: "tenant-session" });
    expect(withTenantSession(handler)).toHaveLength(3);
  });

  it("is a different guard from a tenant route with a permission, and from a plain session", () => {
    expect(guardsEqual({ kind: "tenant-session" }, { kind: "tenant-session" })).toBe(true);
    expect(guardsEqual({ kind: "tenant-session" }, { kind: "tenant", permission: "settings:manage" })).toBe(false);
    expect(guardsEqual({ kind: "tenant-session" }, { kind: "session" })).toBe(false);
  });

  it("is described as the caller's own data, with no role named", () => {
    expect(describeGuard({ kind: "tenant-session" })).toBe("Tenant route · any signed-in user of the tenant · the caller's own data only.");
  });
});

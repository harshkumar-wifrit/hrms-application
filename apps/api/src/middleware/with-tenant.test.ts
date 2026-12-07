import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Request, Response } from "express";
import { ModuleCode, Role } from "@hrms/shared";

const { verifyAccessToken, tenantModuleFindUnique, userFindUnique, userRoleFindMany, joiningFindUnique, joinEventFindFirst, mfaFactorFindFirst, mfaRoleFindFirst } =
  vi.hoisted(() => ({
    verifyAccessToken: vi.fn(),
    tenantModuleFindUnique: vi.fn(),
    userFindUnique: vi.fn(),
    userRoleFindMany: vi.fn(),
    // Spec 46: the pre-joining gate reads the employee's joining and their `join` event.
    joiningFindUnique: vi.fn(),
    joinEventFindFirst: vi.fn(),
    mfaFactorFindFirst: vi.fn(),
    mfaRoleFindFirst: vi.fn(),
  }));
vi.mock("../lib/cookies.js", () => ({ ACCESS_TOKEN_COOKIE: "access_token" }));
vi.mock("../lib/tokens.js", () => ({ verifyAccessToken }));

// The gates read through tenantTransaction() → scopedPrisma.$transaction(cb), which hands cb a tx. The
// real tenant-scope module runs (it also owns the AsyncLocalStorage context these tests assert on), on
// top of a fake client whose transaction client serves the lookups the gates make: the user's row, the
// module subscription and the user's role assignments.
type Held = {
  scopeEntityId: string | null;
  scopeBranchId: string | null;
  scopeDepartmentId: string | null;
  role: { status: string; grants: { permission: string; scope: string }[] };
};
let heldNow: Held[] = [];

vi.mock("../lib/prisma.js", () => {
  const tx = {
    $executeRaw: vi.fn(),
    tenantModule: { findUnique: tenantModuleFindUnique },
    user: { findUnique: userFindUnique },
    // Nobody here holds a role that requires a second factor (spec 32), so the gate has nothing to look for.
    mfaFactor: { findFirst: mfaFactorFindFirst },
    employeeJoining: { findUnique: joiningFindUnique },
    employmentEvent: { findFirst: joinEventFindFirst },
    // Decision OWN-1: nobody here owns the company (`findFirst`), and there is no legacy owner record.
    tenant: { findUnique: async () => ({ timezone: "UTC" }), findFirst: async () => null },
    // `userRoleFindMany` is where a test says which roles the user holds, in a nested shape (assignment + its
    // role + grants). loadAccess asks the database for them in two flat queries, so these two views of the same
    // data are derived from it — in the order loadAccess calls them.
    userRole: {
      findFirst: mfaRoleFindFirst,
      findMany: async (args: unknown) => {
        heldNow = (await userRoleFindMany(args)) as Held[];
        return heldNow.map((held, index) => ({ roleId: `role-${index}`, scopeEntityId: held.scopeEntityId, scopeBranchId: held.scopeBranchId, scopeDepartmentId: held.scopeDepartmentId }));
      },
    },
    // Spec 78: nobody here has an individual override, so effective access is the role union (and no Allow adds MFA).
    userPermissionOverride: { findMany: async () => [], findFirst: async () => null },
    roleGrant: {
      findMany: async () =>
        heldNow.flatMap((held, index) => (held.role.status === "active" ? held.role.grants.map((grant) => ({ roleId: `role-${index}`, ...grant })) : [])),
    },
  };
  return { appPrisma: { $extends: vi.fn(() => ({ $transaction: async (callback: (client: typeof tx) => unknown) => callback(tx) })) } };
});

import { withTenant, withTenantSession } from "./with-tenant.js";
import { getTenantContext } from "../lib/tenant-scope.js";
import { mfaPolicy } from "../lib/mfa/policy.js";
import { getRoleTemplate, PRIMARY_ROLE_TEMPLATE, type PrimaryRole } from "../lib/access/role-templates.js";

const DAY = 24 * 60 * 60 * 1000;
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY);
// A stored row with a comfortably-future endsAt, so the stored `status` is the only thing that varies.
const moduleRow = (overrides: Record<string, unknown> = {}) => ({
  status: "active",
  endsAt: daysFromNow(90),
  graceDays: 0,
  ...overrides,
});

// What the database holds for a user who has just their old primary role's template — the migration's backfill.
const assignmentFor = (templateCode: Parameters<typeof getRoleTemplate>[0], overrides: Record<string, unknown> = {}) => ({
  scopeEntityId: null,
  scopeBranchId: null,
  scopeDepartmentId: null,
  role: { status: "active", grants: getRoleTemplate(templateCode).grants.map(({ permission, scope }) => ({ permission, scope })) },
  ...overrides,
});

const makeReq = (): Request => ({ cookies: { access_token: "token" } }) as unknown as Request;
const makeRes = (): Response => ({}) as unknown as Response;

describe("withTenant", () => {
  beforeEach(() => {
    verifyAccessToken.mockReset();
    tenantModuleFindUnique.mockReset();
    userFindUnique.mockReset();
    // By default the user's row agrees with whatever the token claims; the tests under "live user
    // check" override this to make the two disagree.
    userFindUnique.mockImplementation(async () => {
      const payload = verifyAccessToken("") as { tenantId: string; role: string };
      return { tenantId: payload.tenantId, role: payload.role, status: "active", employeeId: "emp-1" };
    });
    // By default nobody needs a second factor and nobody is a joiner.
    mfaFactorFindFirst.mockReset();
    mfaFactorFindFirst.mockResolvedValue(null);
    mfaRoleFindFirst.mockReset();
    mfaRoleFindFirst.mockResolvedValue(null);
    joiningFindUnique.mockReset();
    joiningFindUnique.mockResolvedValue(null);
    joinEventFindFirst.mockReset();
    joinEventFindFirst.mockResolvedValue(null);
    // By default a user holds the template their primary role maps to, however the user row was set up.
    userRoleFindMany.mockReset();
    userRoleFindMany.mockImplementation(async () => {
      const row = (await userFindUnique.mock.results.at(-1)?.value) as { role: PrimaryRole } | null;
      return row && row.role in PRIMARY_ROLE_TEMPLATE ? [assignmentFor(PRIMARY_ROLE_TEMPLATE[row.role])] : [];
    });
  });

  it("401s when the token cannot be verified", async () => {
    verifyAccessToken.mockImplementation(() => {
      throw new Error("bad token");
    });
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" });

    await middleware(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 401, code: "UNAUTHORIZED" }));
    expect(tenantModuleFindUnique).not.toHaveBeenCalled();
  });

  it("403s a platform_admin token — it has no tenantId to resolve", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: null, role: Role.PlatformAdmin });
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" });

    await middleware(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ status: 403, code: "FORBIDDEN", message: expect.stringMatching(/platform admin/i) }),
    );
    expect(tenantModuleFindUnique).not.toHaveBeenCalled();
  });

  it("returns MODULE_LOCKED when the tenant has no subscription row for the module", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
    tenantModuleFindUnique.mockResolvedValue(null);
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" });

    await middleware(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "MODULE_LOCKED" }));
    expect(tenantModuleFindUnique).toHaveBeenCalledWith({
      where: { tenantId_moduleCode: { tenantId: "tenant-a", moduleCode: ModuleCode.CoreHr } },
    });
  });

  it.each([
    ["expired", { status: "expired", endsAt: daysFromNow(-10) }],
    ["suspended", { status: "suspended" }],
  ])("returns MODULE_LOCKED when the subscription status is %s", async (_label, overrides) => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
    tenantModuleFindUnique.mockResolvedValue(moduleRow(overrides));
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" });

    await middleware(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "MODULE_LOCKED" }));
  });

  // The regression the stored-status check missed: nothing flips `status` when endsAt passes.
  it("returns MODULE_LOCKED when stored status is active but endsAt has passed (graceDays 0)", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
    tenantModuleFindUnique.mockResolvedValue(moduleRow({ status: "active", endsAt: daysFromNow(-1) }));
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" });

    await middleware(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "MODULE_LOCKED" }));
  });

  it("returns MODULE_LOCKED once grace has also run out", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
    tenantModuleFindUnique.mockResolvedValue(moduleRow({ endsAt: daysFromNow(-2), graceDays: 1 }));
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" });

    await middleware(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "MODULE_LOCKED" }));
  });

  it("keeps the module usable while inside the grace window", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
    tenantModuleFindUnique.mockResolvedValue(moduleRow({ endsAt: daysFromNow(-2), graceDays: 5 }));
    const handler = vi.fn((_req, res: Response) => res.end());
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" });

    await middleware(makeReq(), { end: vi.fn() } as unknown as Response, next);

    expect(handler).toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it("returns MODULE_LOCKED for a suspended module even when endsAt is in the future", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
    tenantModuleFindUnique.mockResolvedValue(moduleRow({ status: "suspended", endsAt: daysFromNow(200) }));
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" });

    await middleware(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "MODULE_LOCKED" }));
  });

  it.each(["active", "expiring"])("treats subscription status %s as usable", async (status) => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
    tenantModuleFindUnique.mockResolvedValue(moduleRow({ status }));
    const handler = vi.fn((_req, res: Response) => res.end());
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" });

    await middleware(makeReq(), { end: vi.fn() } as unknown as Response, next);

    expect(handler).toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it("403s when the role's permission scope is none", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Employee });
    tenantModuleFindUnique.mockResolvedValue(moduleRow());
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "settings:manage" });

    await middleware(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "FORBIDDEN" }));
  });

  it("on success attaches {userId, tenantId, role, scope, access} and runs the handler inside tenant context", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
    tenantModuleFindUnique.mockResolvedValue(moduleRow());

    let capturedTenant: unknown;
    let capturedContext: unknown;
    const handler = vi.fn((req: Request) => {
      capturedTenant = req.tenant;
      capturedContext = getTenantContext();
    });
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" });

    await middleware(makeReq(), makeRes(), next);

    expect(next).not.toHaveBeenCalled();
    expect(capturedTenant).toMatchObject({ userId: "u1", tenantId: "tenant-a", role: Role.Hr, scope: "all" });
    expect((capturedTenant as { access: { employeeId: string } }).access.employeeId).toBe("emp-1");
    expect(capturedContext).toEqual({ tenantId: "tenant-a" });
  });

  describe("live user check", () => {
    const run = async (handler: Parameters<typeof withTenant>[0], options: Parameters<typeof withTenant>[1]) => {
      const next = vi.fn() as unknown as NextFunction;
      await withTenant(handler, options)(makeReq(), { end: vi.fn() } as unknown as Response, next);
      return next;
    };

    it("401s a disabled user holding a still-valid token, before any module or permission check", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.TenantAdmin });
      userFindUnique.mockResolvedValue({ tenantId: "tenant-a", role: Role.TenantAdmin, status: "disabled" });
      const handler = vi.fn();

      const next = await run(handler, { permission: "settings:manage" });

      expect(handler).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 401, code: "UNAUTHORIZED" }));
      expect(tenantModuleFindUnique).not.toHaveBeenCalled();
    });

    it("401s when the user no longer exists", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
      userFindUnique.mockResolvedValue(null);
      const handler = vi.fn();

      const next = await run(handler, { permission: "settings:manage" });

      expect(handler).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }));
    });

    it("401s when the user's row belongs to a different tenant than the token claims", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.TenantAdmin });
      userFindUnique.mockResolvedValue({ tenantId: "tenant-b", role: Role.TenantAdmin, status: "active" });
      const handler = vi.fn();

      const next = await run(handler, { permission: "settings:manage" });

      expect(handler).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }));
    });

    it("looks the user up by the id in the token", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.TenantAdmin });

      await run(
        vi.fn((_req, res: Response) => res.end()),
        { permission: "settings:manage" },
      );

      expect(userFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "u1" } }));
    });

    it("uses the role in the database, not the stale one in the token — a demotion applies on the next request", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.TenantAdmin });
      userFindUnique.mockResolvedValue({ tenantId: "tenant-a", role: Role.Employee, status: "active" });
      const handler = vi.fn();

      const next = await run(handler, { permission: "settings:manage" });

      expect(handler).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "FORBIDDEN" }));
    });

    it("uses the role in the database for a promotion too, and exposes it on req.tenant and req.auth", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Employee });
      userFindUnique.mockResolvedValue({ tenantId: "tenant-a", role: Role.TenantAdmin, status: "active" });
      let seen: { tenant: unknown; auth: unknown } | undefined;
      const handler = vi.fn((req: Request) => {
        seen = { tenant: req.tenant, auth: req.auth };
      });

      const next = await run(handler, { permission: "settings:manage" });

      expect(next).not.toHaveBeenCalled();
      expect(seen?.tenant).toMatchObject({ userId: "u1", tenantId: "tenant-a", role: Role.TenantAdmin, scope: "all" });
      expect(seen?.auth).toEqual({ userId: "u1", tenantId: "tenant-a", role: Role.TenantAdmin });
    });

    it("lets an invited user through — only disabled is refused", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.TenantAdmin });
      userFindUnique.mockResolvedValue({ tenantId: "tenant-a", role: Role.TenantAdmin, status: "invited" });
      const handler = vi.fn((_req, res: Response) => res.end());

      const next = await run(handler, { permission: "settings:manage" });

      expect(handler).toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    });
  });

  describe("without a module", () => {
    it("skips the subscription gate entirely, so a tenant with every module lapsed can still reach the route", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.TenantAdmin });
      tenantModuleFindUnique.mockResolvedValue(null);
      const handler = vi.fn((_req, res: Response) => res.end());
      const next = vi.fn() as unknown as NextFunction;

      await withTenant(handler, { permission: "settings:manage" })(makeReq(), { end: vi.fn() } as unknown as Response, next);

      expect(handler).toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
      expect(tenantModuleFindUnique).not.toHaveBeenCalled();
    });

    it("still enforces the permission", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
      const handler = vi.fn();
      const next = vi.fn() as unknown as NextFunction;

      await withTenant(handler, { permission: "settings:manage" })(makeReq(), makeRes(), next);

      expect(handler).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "FORBIDDEN" }));
    });
  });

  describe("roles (spec 25)", () => {
    const run = async (handler: Parameters<typeof withTenant>[0], options: Parameters<typeof withTenant>[1]) => {
      const next = vi.fn() as unknown as NextFunction;
      await withTenant(handler, options)(makeReq(), { end: vi.fn() } as unknown as Response, next);
      return next;
    };

    it("grants the union of every role the user holds, not just their primary one", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Manager });
      userRoleFindMany.mockResolvedValue([assignmentFor("manager"), assignmentFor("auditor")]);
      let scopes: unknown;
      const handler = vi.fn((req: Request) => {
        scopes = req.tenant?.scope;
      });

      // manager has no audit:read; the auditor role it also holds does.
      const next = await run(handler, { permission: "audit:read" });

      expect(next).not.toHaveBeenCalled();
      expect(scopes).toBe("all");
    });

    it("reports the widest scope across roles", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Manager });
      userRoleFindMany.mockResolvedValue([assignmentFor("manager"), assignmentFor("hr_admin")]);
      let seen: unknown;
      const handler = vi.fn((req: Request) => {
        seen = req.tenant?.scope;
      });

      await run(handler, { permission: "employee:read" });

      expect(seen).toBe("all");
    });

    it("reads the roles on every request, so a revoke applies on the very next one without a re-login", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Manager });

      userRoleFindMany.mockResolvedValueOnce([assignmentFor("manager"), assignmentFor("auditor")]);
      const first = await run(vi.fn((_req, res: Response) => res.end()), { permission: "audit:read" });
      expect(first).not.toHaveBeenCalled();

      userRoleFindMany.mockResolvedValueOnce([assignmentFor("manager")]);
      const handler = vi.fn();
      const second = await run(handler, { permission: "audit:read" });

      expect(handler).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "FORBIDDEN" }));
      expect(userRoleFindMany).toHaveBeenCalledTimes(2);
    });

    it("gives a user with no role assignments no access at all — the primary role on the row grants nothing", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.TenantAdmin });
      userRoleFindMany.mockResolvedValue([]);
      const handler = vi.fn();

      const next = await run(handler, { permission: "employee:read" });

      expect(handler).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "FORBIDDEN" }));
    });

    it("ignores a role that has been deactivated", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
      userRoleFindMany.mockResolvedValue([assignmentFor("hr_admin", { role: { status: "inactive", grants: [{ permission: "employee:read", scope: "all" }] } })]);
      const handler = vi.fn();

      const next = await run(handler, { permission: "employee:read" });

      expect(handler).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403 }));
    });

    it("loads the roles of the user in the token, scoped by the tenant client", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });

      await run(vi.fn((_req, res: Response) => res.end()), { permission: "employee:read" });

      expect(userRoleFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: "u1" } }));
    });

    it("does not load roles for a disabled user", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
      userFindUnique.mockResolvedValue({ tenantId: "tenant-a", role: Role.Hr, status: "disabled", employeeId: null });

      await run(vi.fn(), { permission: "employee:read" });

      expect(userRoleFindMany).not.toHaveBeenCalled();
    });
  });

  describe("permission as a list — \"any of\" (spec 26a)", () => {
    const run = async (handler: Parameters<typeof withTenant>[0], options: Parameters<typeof withTenant>[1]) => {
      const next = vi.fn() as unknown as NextFunction;
      await withTenant(handler, options)(makeReq(), { end: vi.fn() } as unknown as Response, next);
      return next;
    };

    it("lets the request through on the second permission in the list when the first is none", async () => {
      // hr_admin has role:assign at none and settings:manage at none too by default — use a role that
      // holds exactly one of the two listed permissions.
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.TenantAdmin });
      userRoleFindMany.mockResolvedValue([assignmentFor("organization_admin")]);
      const handler = vi.fn((_req, res: Response) => res.end());

      const next = await run(handler, { permission: ["settings:manage", "role:assign"] });

      expect(handler).toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    });

    it("403s only when every permission in the list is none", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Employee });
      userRoleFindMany.mockResolvedValue([assignmentFor("employee")]);
      const handler = vi.fn();

      const next = await run(handler, { permission: ["settings:manage", "role:assign"] });

      expect(handler).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "FORBIDDEN" }));
    });

    it("attaches the widest scope across the list, not just the first permission's", async () => {
      verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.TenantAdmin });
      userRoleFindMany.mockResolvedValue([assignmentFor("organization_admin")]);
      let seen: unknown;
      const handler = vi.fn((req: Request) => {
        seen = req.tenant?.scope;
      });

      await run(handler, { permission: ["settings:manage", "role:assign"] });

      expect(seen).toBe("all");
    });
  });

  it("never resolves tenant context outside of the handler's execution", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Hr });
    tenantModuleFindUnique.mockResolvedValue(moduleRow());

    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    const middleware = withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" });

    await middleware(makeReq(), makeRes(), next);

    expect(getTenantContext()).toBeUndefined();
  });
});

// withTenantSession (spec 30): the same session and tenant gates, with no module and no permission, for routes that
// only ever return the caller's own data (their notifications).
describe("withTenantSession", () => {
  beforeEach(() => {
    verifyAccessToken.mockReset();
    tenantModuleFindUnique.mockReset();
    userFindUnique.mockReset();
    userRoleFindMany.mockReset();
    userRoleFindMany.mockResolvedValue([]);
    userFindUnique.mockImplementation(async () => ({ tenantId: "tenant-a", role: Role.Employee, status: "active", employeeId: "emp-1" }));
  });

  it("admits a user who holds no role at all, runs the handler in their tenant, and never looks at a module", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Employee });
    const seen: { tenantId?: string; userId?: string; scope?: string; context?: string }[] = [];
    const handler = vi.fn((req: Request) => {
      seen.push({ tenantId: req.tenant?.tenantId, userId: req.tenant?.userId, scope: req.tenant?.scope, context: getTenantContext()?.tenantId });
    });
    const next = vi.fn() as unknown as NextFunction;

    await withTenantSession(handler as never)(makeReq(), makeRes(), next);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
    expect(seen).toEqual([{ tenantId: "tenant-a", userId: "u1", scope: "self", context: "tenant-a" }]);
    expect(tenantModuleFindUnique).not.toHaveBeenCalled();
  });

  it("takes the tenant from the token only", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Employee });
    const handler = vi.fn();
    const req = { cookies: { access_token: "token" }, headers: { "x-tenant-id": "tenant-b" }, query: { tenantId: "tenant-b" }, body: { tenantId: "tenant-b" } } as unknown as Request;

    await withTenantSession(handler as never)(req, makeRes(), vi.fn() as unknown as NextFunction);

    expect((handler.mock.calls[0]![0] as Request).tenant?.tenantId).toBe("tenant-a");
  });

  it("401s a disabled user, like every tenant route, so the web client tries a refresh that fails", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Employee });
    userFindUnique.mockResolvedValue({ tenantId: "tenant-a", role: Role.Employee, status: "disabled", employeeId: "emp-1" });
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;

    await withTenantSession(handler as never)(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 401, code: "UNAUTHORIZED" }));
  });

  it("401s a user who is in another tenant than the token says", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Employee });
    userFindUnique.mockResolvedValue({ tenantId: "tenant-b", role: Role.Employee, status: "active", employeeId: "emp-1" });
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;

    await withTenantSession(handler as never)(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }));
  });

  it("403s a platform admin token — no tenant to resolve", async () => {
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: null, role: Role.PlatformAdmin });
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;

    await withTenantSession(handler as never)(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "FORBIDDEN" }));
  });

  it("401s when the token cannot be verified", async () => {
    verifyAccessToken.mockImplementation(() => {
      throw new Error("bad token");
    });
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;

    await withTenantSession(handler as never)(makeReq(), makeRes(), next);

    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 401 }));
  });
});

// Spec 46: a joiner whose joining date is ahead, or whose joining HR has not confirmed, reaches only the routes marked
// `preJoining: "allow"` — decided centrally here, after MFA, from the `join` event and the joining row.
describe("pre-joining gate (spec 46)", () => {
  const isoDay = (offset: number) => new Date(Date.now() + offset * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const joinOn = (iso: string) => ({ effectiveDate: new Date(`${iso}T00:00:00.000Z`) });

  beforeEach(() => {
    verifyAccessToken.mockReset();
    verifyAccessToken.mockReturnValue({ userId: "u1", tenantId: "tenant-a", role: Role.Employee });
    tenantModuleFindUnique.mockReset();
    tenantModuleFindUnique.mockResolvedValue(moduleRow());
    userFindUnique.mockReset();
    userFindUnique.mockResolvedValue({ tenantId: "tenant-a", role: Role.Employee, status: "active", employeeId: "emp-1" });
    userRoleFindMany.mockReset();
    userRoleFindMany.mockResolvedValue([assignmentFor("employee")]);
    mfaFactorFindFirst.mockReset();
    mfaFactorFindFirst.mockResolvedValue(null);
    mfaRoleFindFirst.mockReset();
    mfaRoleFindFirst.mockResolvedValue(null);
    joiningFindUnique.mockReset();
    joinEventFindFirst.mockReset();
  });

  const future = () => {
    const day = isoDay(10);
    joiningFindUnique.mockResolvedValue({ status: "pending" });
    joinEventFindFirst.mockResolvedValue(joinOn(day));
  };

  it("refuses a future joiner on an ordinary route with 403 PRE_JOINING_RESTRICTED", async () => {
    future();
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    await withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" })(makeReq(), makeRes(), next);
    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: 403, code: "PRE_JOINING_RESTRICTED" }));
  });

  it("refuses a future joiner on a session-only route that does not allow pre-joining (e.g. My tasks, self-service)", async () => {
    future();
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    await withTenantSession(handler as never)(makeReq(), makeRes(), next);
    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: "PRE_JOINING_RESTRICTED" }));
  });

  it("lets a future joiner through a route marked preJoining: allow, and tells the handler their state", async () => {
    future();
    let seen: unknown;
    const handler = vi.fn((req: Request) => {
      seen = req.tenant?.joining;
    });
    const next = vi.fn() as unknown as NextFunction;
    await withTenantSession(handler as never, { preJoining: "allow" })(makeReq(), makeRes(), next);
    expect(handler).toHaveBeenCalled();
    expect(seen).toMatchObject({ state: "pre_joining" });
  });

  it("keeps an unconfirmed joiner restricted once the joining date has come (no full access on day one)", async () => {
    joiningFindUnique.mockResolvedValue({ status: "pending" });
    joinEventFindFirst.mockResolvedValue(joinOn(isoDay(0)));
    const next = vi.fn() as unknown as NextFunction;
    await withTenant(vi.fn(), { module: ModuleCode.CoreHr, permission: "employee:read" })(makeReq(), makeRes(), next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: "PRE_JOINING_RESTRICTED" }));
  });

  it("refuses a cancelled joiner everywhere, even on a pre-joining route", async () => {
    joiningFindUnique.mockResolvedValue({ status: "cancelled" });
    joinEventFindFirst.mockResolvedValue(joinOn(isoDay(5)));
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    await withTenantSession(handler as never, { preJoining: "allow" })(makeReq(), makeRes(), next);
    expect(handler).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: "PRE_JOINING_RESTRICTED" }));
  });

  it("gives a confirmed joiner full access from the joining date", async () => {
    joiningFindUnique.mockResolvedValue({ status: "confirmed" });
    joinEventFindFirst.mockResolvedValue(joinOn(isoDay(0)));
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    await withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" })(makeReq(), makeRes(), next);
    expect(handler).toHaveBeenCalled();
  });

  it("leaves an employee who never had a joining untouched (no clock read needed)", async () => {
    joiningFindUnique.mockResolvedValue(null);
    joinEventFindFirst.mockResolvedValue(null);
    const handler = vi.fn();
    const next = vi.fn() as unknown as NextFunction;
    await withTenant(handler, { module: ModuleCode.CoreHr, permission: "employee:read" })(makeReq(), makeRes(), next);
    expect(handler).toHaveBeenCalled();
  });

  it("puts MFA first: a future joiner who must enrol a factor is told MFA_ENROLLMENT_REQUIRED", async () => {
    future();
    mfaRoleFindFirst.mockResolvedValue({ id: "role-needing-mfa" });
    const before = mfaPolicy.enforceRequired;
    mfaPolicy.enforceRequired = true;
    try {
      const next = vi.fn() as unknown as NextFunction;
      await withTenantSession(vi.fn() as never, { preJoining: "allow" })(makeReq(), makeRes(), next);
      expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: "MFA_ENROLLMENT_REQUIRED" }));
      expect(joiningFindUnique).not.toHaveBeenCalled();
    } finally {
      mfaPolicy.enforceRequired = before;
    }
  });
});

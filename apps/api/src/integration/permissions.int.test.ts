import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role, type Role as RoleType } from "@hrms/shared";
import { API_MOUNTS } from "../app.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { LEGACY_MATRIX, LEGACY_TENANT_ROLES, type LegacyTenantRole } from "../test-support/fixtures/legacy-role-matrix.fixture.js";
import { PERMISSIONS, widerScope, type Permission, type Scope } from "../lib/access/rbac.js";
import { getRoleTemplate, PRIMARY_ROLE_TEMPLATE } from "../lib/access/role-templates.js";
import {
  cleanupCreated,
  createPlatformAdmin,
  createTenant,
  createUser,
  createEmployeeTree,
  tokenFor,
  type EmployeeTree,
  type TestSession,
  type TestTenant,
} from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { PERMISSION_ROUTES, ROUTE_CASES } from "../test-support/route-cases.js";
import { enumerateRoutes, fillPathParams } from "../test-support/routes.js";

// The four tenant roles that existed before spec 25. Their users now hold templates through UserRole rows, so
// this suite is the "before and after" check: the cells that existed come from the pre-spec-25 matrix
// (legacy-role-matrix.fixture.ts), the keys added since come from the role templates.
const roles: readonly LegacyTenantRole[] = LEGACY_TENANT_ROLES;
const permissions: readonly Permission[] = PERMISSIONS;

const expectedScope = (role: LegacyTenantRole, permission: Permission): Scope => {
  const legacy = (LEGACY_MATRIX[role] as Partial<Record<Permission, Scope>>)[permission];
  if (legacy) return legacy;
  return getRoleTemplate(PRIMARY_ROLE_TEMPLATE[role]).grants.find((grant) => grant.permission === permission)?.scope ?? "none";
};

// A route can require "any of" a list of permissions (spec 26a) — the widest scope across them, same as
// `withTenant`'s own gate.
const expectedScopeAnyOf = (role: LegacyTenantRole, permission: Permission | Permission[]): Scope =>
  (Array.isArray(permission) ? permission : [permission]).reduce<Scope>(
    (widest, p) => widerScope(widest, expectedScope(role, p)),
    "none",
  );

type Listed = { items: { id: string }[] };

describe("PLT-004 permission matrix, generated from rbac.ts", () => {
  let server: TestServer;
  let tenant: TestTenant;
  let tree: EmployeeTree;
  const sessions = new Map<RoleType, TestSession>();
  const clients = new Map<RoleType, ApiClient>();
  let platform: ApiClient;

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    tree = await createEmployeeTree(tenant);

    for (const role of roles) {
      // The manager is placed in the middle of the reporting tree so the team scope has something to walk.
      const { user } = await createUser(tenant, role, role === Role.Manager ? { employee: tree.manager } : {});
      const session = tokenFor(user);
      sessions.set(role, session);
      clients.set(role, createClient(server.baseUrl, session));
    }
    platform = createClient(server.baseUrl, tokenFor(await createPlatformAdmin()));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("every permission in the matrix has an entry in PERMISSION_ROUTES", () => {
    const missing = permissions.filter((permission) => !(permission in PERMISSION_ROUTES));
    expect(missing).toEqual([]);
  });

  for (const permission of permissions) {
    const target = PERMISSION_ROUTES[permission];
    if (!target) {
      it.todo(`${permission} — no route enforces this permission yet; add one to PERMISSION_ROUTES with the spec that builds it`);
      continue;
    }

    describe(`${permission} via ${target.method} ${target.path}`, () => {
      for (const role of roles) {
        const scope = expectedScope(role, permission);
        const expected = scope === "none" ? 403 : scope === "self" ? target.selfStatus : 200;

        it(`${role} (${scope}) → ${expected}`, async () => {
          const response = await clients.get(role)!.request<ErrorBody>(target.method, target.path);
          expect(response.status, response.text).toBe(expected);
          if (expected === 403) expect(response.body.error.code).toBe("FORBIDDEN");
        });
      }

      it("platform_admin → 403 (never reaches a tenant permission check)", async () => {
        const response = await platform.request(target.method, target.path);
        expect(response.status).toBe(403);
      });
    });
  }

  describe("team scope (manager)", () => {
    it("the employee list holds exactly the manager's direct and indirect reports", async () => {
      const response = await clients.get(Role.Manager)!.get<Listed>("/api/core-hr/employees?pageSize=100&status=all");
      expect(response.status).toBe(200);
      expect(response.body.items.map((item) => item.id).sort()).toEqual([tree.direct.id, tree.indirect.id].sort());
    });

    it("a direct and an indirect report open (200)", async () => {
      const manager = clients.get(Role.Manager)!;
      expect((await manager.get(`/api/core-hr/employees/${tree.direct.id}`)).status).toBe(200);
      expect((await manager.get(`/api/core-hr/employees/${tree.indirect.id}`)).status).toBe(200);
      expect((await manager.get(`/api/core-hr/employees/${tree.indirect.id}/audit`)).status).toBe(200);
    });

    it("their own manager, themselves and a non-report are 404 — not 403", async () => {
      const manager = clients.get(Role.Manager)!;
      for (const hidden of [tree.top, tree.manager, tree.outsider]) {
        expect((await manager.get(`/api/core-hr/employees/${hidden.id}`)).status, hidden.name).toBe(404);
        expect((await manager.get(`/api/core-hr/employees/${hidden.id}/audit`)).status, hidden.name).toBe(404);
      }
    });

    it("tenant_admin and hr see everyone", async () => {
      for (const role of [Role.TenantAdmin, Role.Hr]) {
        const response = await clients.get(role)!.get<Listed>("/api/core-hr/employees?pageSize=100&status=all");
        const ids = response.body.items.map((item) => item.id);
        for (const employee of [tree.top, tree.manager, tree.direct, tree.indirect, tree.outsider]) {
          expect(ids, `${role} should see ${employee.name}`).toContain(employee.id);
        }
      }
    });
  });

  describe("the employee role is refused on the employees directory", () => {
    it("the list is 403 (employee:read is `self`, which means ESS, not this directory)", async () => {
      const employee = clients.get(Role.Employee)!;
      expect((await employee.get("/api/core-hr/employees")).status).toBe(403);
    });

    it("EMP-003 their own record opens (spec 34) and a colleague's is a 404, not a 403", async () => {
      const employee = clients.get(Role.Employee)!;
      const user = await ownerPrisma.user.findUniqueOrThrow({ where: { id: sessions.get(Role.Employee)!.userId } });
      expect((await employee.get(`/api/core-hr/employees/${user.employeeId}`)).status).toBe(200);
      expect((await employee.get(`/api/core-hr/employees/${tree.outsider.id}`)).status).toBe(404);
    });
  });

  describe("every tenant route enforces the matrix's `none` cells", () => {
    const tenantRoutes = enumerateRoutes(API_MOUNTS).flatMap((route) => {
      const routeCase = ROUTE_CASES[route.key];
      return routeCase?.kind === "tenant" ? [{ route, permission: routeCase.permission }] : [];
    });

    it("has tenant routes to check", () => {
      expect(tenantRoutes.length).toBeGreaterThan(0);
    });

    for (const { route, permission } of tenantRoutes) {
      it(`${route.key} (${permission}) is 403 for every role the matrix denies`, async () => {
        const denied = roles.filter((role) => expectedScopeAnyOf(role, permission) === "none");
        await Promise.all(
          denied.map(async (role) => {
            const response = await clients.get(role)!.request<ErrorBody>(route.method, fillPathParams(route.path));
            expect(response.status, `${role} on ${route.key}`).toBe(403);
            expect(response.body.error.code).toBe("FORBIDDEN");
          }),
        );
      });
    }

    it("PLT-004 settings: hr, manager and employee are 403 on every /api/settings route", async () => {
      const settingsRoutes = tenantRoutes.filter(({ route }) => route.path.startsWith("/api/settings"));
      expect(settingsRoutes.length).toBeGreaterThan(0);

      // HR Admin configures policies and their employee groups (`policy:configure`, specs 33 and 50);
      // the rest of Settings is Super Admin's.
      // Leave types and their document options are HR Admin's too (`leave:policy`, spec 57).
      const hrMayReach = (path: string): boolean => path.startsWith("/api/settings/policies") || path.startsWith("/api/settings/employee-groups")
        || path.startsWith("/api/settings/leave-types") || path.startsWith("/api/settings/leave-document-types");

      await Promise.all(
        settingsRoutes.flatMap(({ route }) =>
          [Role.Hr, Role.Manager, Role.Employee].filter((role) => !(role === Role.Hr && hrMayReach(route.path))).map(async (role) => {
            const response = await clients.get(role)!.request(route.method, fillPathParams(route.path));
            expect(response.status, `${role} on ${route.key}`).toBe(403);
          }),
        ),
      );
    });
  });
});

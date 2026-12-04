// Spec 42 §1 / PRD §17 area 3 / PLT-004: route-level authorization for all 13 PRD role templates.
//
// permissions.int.test.ts covers the four legacy primary roles. This suite gives each of the 13 templates to its own
// user (primary role label `employee`, which carries no authority) and sweeps:
//   1. every permission's representative route (PERMISSION_ROUTES): none → 403, self → the route's self status,
//      any other scope → 200;
//   2. every tenant route in ROUTE_CASES: 403 FORBIDDEN exactly when the template grants none of the route's
//      permissions, and never 403 FORBIDDEN when it grants one.
// The expectation is read from the shipped template, and prd-matrix-gate.test.ts pins the template to PRD §7 — so a
// template drifting from the PRD fails there, and a guard drifting from the template fails here.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { API_MOUNTS } from "../app.js";
import { PERMISSIONS, TARGETED_SCOPES, widerScope, type Permission, type Scope } from "../lib/access/rbac.js";
import { getRoleTemplate, ROLE_TEMPLATE_CODES, type RoleTemplateCode } from "../lib/access/role-templates.js";
import { cleanupCreated, createTenant, createUser, grantRole, tokenFor, type TestTenant } from "../test-support/factories.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { PERMISSION_ROUTES, ROUTE_CASES } from "../test-support/route-cases.js";
import { enumerateRoutes, fillPathParams } from "../test-support/routes.js";

const scopeOf = (code: RoleTemplateCode, permission: Permission): Scope =>
  getRoleTemplate(code).grants.find((grant) => grant.permission === permission)?.scope ?? "none";

const scopeAnyOf = (code: RoleTemplateCode, permission: Permission | Permission[]): Scope =>
  (Array.isArray(permission) ? permission : [permission]).reduce<Scope>((widest, p) => widerScope(widest, scopeOf(code, p)), "none");

describe("Spec 42 PLT-004 route authorization for the 13 PRD role templates", () => {
  let server: TestServer;
  let tenant: TestTenant;
  const clients = new Map<RoleTemplateCode, ApiClient>();

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    // A targeted scope (entity / branch / department) grants nothing until the assignment names its target — fail
    // closed by design (rbac.ts TARGETED_SCOPES). Templates with such grants are assigned to one department here.
    const department = await ownerPrisma.department.create({ data: { tenantId: tenant.id, name: `Matrix ${tenant.marker}` } });
    const targeted = (code: RoleTemplateCode): boolean =>
      getRoleTemplate(code).grants.some((grant) => (TARGETED_SCOPES as readonly Scope[]).includes(grant.scope));
    for (const code of ROLE_TEMPLATE_CODES) {
      const { user } = await createUser(tenant, Role.Employee, { templates: [] });
      await grantRole(tenant, user.id, code, targeted(code) ? { scopeDepartmentId: department.id } : {});
      clients.set(code, createClient(server.baseUrl, tokenFor(user)));
    }
  }, 120_000);

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("has a user for each of the 13 templates", () => {
    expect(clients.size).toBe(13);
  });

  describe("representative route per permission", () => {
    for (const permission of PERMISSIONS) {
      const target = PERMISSION_ROUTES[permission];
      if (!target) continue;
      it(`${permission} via ${target.method} ${target.path}`, async () => {
        const problems: string[] = [];
        for (const code of ROLE_TEMPLATE_CODES) {
          const scope = scopeOf(code, permission);
          const expected = scope === "none" ? 403 : scope === "self" ? target.selfStatus : 200;
          const response = await clients.get(code)!.request(target.method, target.path);
          if (response.status !== expected) problems.push(`${code} (${scope}): expected ${expected}, got ${response.status}`);
        }
        expect(problems, problems.join("; ")).toEqual([]);
      });
    }
  });

  describe("every tenant route: denied exactly when the template lacks the permission", () => {
    const tenantRoutes = enumerateRoutes(API_MOUNTS).flatMap((route) => {
      const routeCase = ROUTE_CASES[route.key];
      return routeCase?.kind === "tenant" ? [{ route, permission: routeCase.permission }] : [];
    });

    it("has tenant routes to check", () => {
      expect(tenantRoutes.length).toBeGreaterThan(50);
    });

    for (const { route, permission } of tenantRoutes) {
      it(`${route.key}`, async () => {
        const problems: string[] = [];
        await Promise.all(
          ROLE_TEMPLATE_CODES.map(async (code) => {
            const scope = scopeAnyOf(code, permission);
            const response = await clients.get(code)!.request<ErrorBody>(route.method, fillPathParams(route.path));
            const forbidden = response.status === 403 && response.body?.error?.code === "FORBIDDEN";
            if (scope === "none" && !forbidden) problems.push(`${code}: expected 403 FORBIDDEN, got ${response.status}`);
            // Named exception: a `self` grant is employee self-service; directory and admin routes refuse it (403) and the
            // self routes are checked through PERMISSION_ROUTES' selfStatus above.
            if (scope !== "none" && scope !== "self" && forbidden) problems.push(`${code} (${scope}): granted but got 403 FORBIDDEN`);
          }),
        );
        expect(problems, problems.join("; ")).toEqual([]);
      });
    }
  });
});

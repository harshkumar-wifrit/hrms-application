import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ModuleCode, Role } from "@hrms/shared";
import { API_MOUNTS } from "../app.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { cleanupCreated, createPlatformAdmin, createTenant, createUser, tokenFor, type TestTenant } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ROUTE_CASES } from "../test-support/route-cases.js";
import { enumerateRoutes, fillPathParams } from "../test-support/routes.js";

const tenantRoutes = enumerateRoutes(API_MOUNTS).flatMap((route) => {
  const routeCase = ROUTE_CASES[route.key];
  return routeCase?.kind === "tenant" ? [{ route, module: routeCase.module }] : [];
});

describe("module gating: the subscription decides API access", () => {
  let server: TestServer;
  let tenant: TestTenant;
  let platform: ApiClient;
  let admin: ApiClient;

  const setModule = async (code: ModuleCode, enabled: boolean): Promise<void> => {
    const response = await platform.patch(`/api/tenants/${tenant.id}/modules/${code}/toggle`, { enabled });
    expect(response.status, response.text).toBe(200);
  };

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    platform = createClient(server.baseUrl, tokenFor(await createPlatformAdmin()));
    admin = createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.TenantAdmin)).user));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  for (const module of Object.values(ModuleCode)) {
    const moduleRoutes = tenantRoutes.filter((entry) => entry.module === module);

    if (moduleRoutes.length === 0) {
      it.todo(`${module} — no route belongs to this module yet; its first route's manifest entry makes this test run`);
      continue;
    }

    it(`${module} suspended → every ${module} route is 403 MODULE_LOCKED, and works again when re-enabled`, async () => {
      await setModule(module, false);
      try {
        // Independent reads, so concurrent: against a remote database one after another takes most of the test timeout.
        await Promise.all(
          moduleRoutes.map(async ({ route }) => {
            const response = await admin.request<ErrorBody>(route.method, fillPathParams(route.path));
            expect(response.status, route.key).toBe(403);
            expect(response.body.error.code, route.key).toBe("MODULE_LOCKED");
          }),
        );
      } finally {
        await setModule(module, true);
      }

      const listRoute = moduleRoutes.find(({ route }) => route.method === "GET" && !route.path.includes(":"));
      expect(listRoute, `${module} needs a parameter-free GET route to prove re-enabling`).toBeDefined();
      expect((await admin.get(listRoute!.route.path)).status).toBe(200);
    });
  }

  it("a module whose end date has passed (no grace) is locked even though its stored status is still active", async () => {
    const stored = await ownerPrisma.tenantModule.findUniqueOrThrow({
      where: { tenantId_moduleCode: { tenantId: tenant.id, moduleCode: "core_hr" } },
    });
    await ownerPrisma.tenantModule.update({
      where: { id: stored.id },
      data: { endsAt: new Date(Date.now() - 24 * 60 * 60 * 1000), graceDays: 0, status: "active" },
    });
    try {
      const response = await admin.get<ErrorBody>("/api/core-hr/departments");
      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("MODULE_LOCKED");
    } finally {
      await ownerPrisma.tenantModule.update({ where: { id: stored.id }, data: { endsAt: stored.endsAt, status: "active" } });
    }
    expect((await admin.get("/api/core-hr/departments")).status).toBe(200);
  });

  it("/api/settings/* stays reachable with every module suspended", async () => {
    const settingsReads = tenantRoutes.filter(
      ({ route, module }) => !module && route.method === "GET" && !route.path.includes(":"),
    );
    expect(settingsReads.length).toBeGreaterThan(0);

    for (const module of Object.values(ModuleCode)) await setModule(module, false);
    try {
      for (const { route } of settingsReads) {
        const response = await admin.get(route.path);
        expect(response.status, `${route.key} with every module suspended`).toBe(200);
      }
      // …while the module routes are all locked.
      expect((await admin.get("/api/core-hr/departments")).status).toBe(403);
    } finally {
      for (const module of Object.values(ModuleCode)) await setModule(module, true);
    }
  });
});

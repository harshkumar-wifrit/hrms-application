import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { API_MOUNTS } from "../app.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import {
  cleanupCreated,
  createEmployee,
  createPlatformAdmin,
  createTenant,
  createUser,
  leakNeedles,
  seedAllModels,
  snapshotTenant,
  tokenFor,
  type TestSession,
} from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ROUTE_CASES, type IsolationContext, type Probe, type TenantRouteCase } from "../test-support/route-cases.js";
import { enumerateRoutes, fillPathParams } from "../test-support/routes.js";

const routes = enumerateRoutes(API_MOUNTS);

// ── the manifest covers exactly the mounted routes ────────────────────────────────────────────────
describe("AC-01 route manifest", () => {
  it("every mounted route has an isolation case", () => {
    const missing = routes.filter((route) => !(route.key in ROUTE_CASES)).map((route) => route.key);
    expect(
      missing.map((key) => `route ${key} has no isolation case`),
      "Add each route to ROUTE_CASES in apps/api/src/test-support/route-cases.ts",
    ).toEqual([]);
  });

  it("every manifest entry is a mounted route (no stale cases)", () => {
    const mounted = new Set(routes.map((route) => route.key));
    const stale = Object.keys(ROUTE_CASES).filter((key) => !mounted.has(key));
    expect(stale.map((key) => `manifest entry ${key} matches no mounted route`)).toEqual([]);
  });
});

type SmuggleVariant = { label: string; apply: (probe: Probe, bTenantId: string, method: string) => { path: string; body?: unknown; headers?: Record<string, string> } };

// The three places a client could try to name a tenant. None of them may have any effect.
const SMUGGLE_VARIANTS: SmuggleVariant[] = [
  { label: "plain", apply: (probe) => ({ path: probe.path, body: probe.body }) },
  {
    label: "tenantId in a header",
    apply: (probe, b) => ({ path: probe.path, body: probe.body, headers: { "x-tenant-id": b, "x-tenant": b } }),
  },
  {
    label: "tenantId in the query",
    apply: (probe, b) => ({
      path: `${probe.path}${probe.path.includes("?") ? "&" : "?"}tenantId=${b}&tenant=${b}`,
      body: probe.body,
    }),
  },
  {
    label: "tenantId in the body",
    apply: (probe, b, method) => ({
      path: probe.path,
      // GET/DELETE carry no body in these routes; every other method gets one, even if it had none.
      body:
        method === "GET" || method === "DELETE"
          ? probe.body
          : { ...((probe.body as Record<string, unknown> | undefined) ?? {}), tenantId: b },
    }),
  },
];

describe("AC-01 cross-tenant isolation sweep", () => {
  let server: TestServer;
  let ctx: IsolationContext;
  let aClient: ApiClient;
  let needlesB: string[];
  const sessions = {} as Record<"tenant_admin" | "hr" | "manager" | "employee" | "platform_admin", TestSession>;

  beforeAll(async () => {
    server = await startTestServer();
    const a = await createTenant();
    const b = await createTenant();
    const rowsA = await seedAllModels(a);
    const rowsB = await seedAllModels(b);
    // HR Admin and Payroll Admin too, so the field-protected sections of the record (spec 34) are writable for the sweep.
    const { user: admin } = await createUser(a, Role.TenantAdmin, { templates: ["super_admin", "hr_admin", "payroll_admin"] });
    const unique = (prefix: string): string => `${prefix}-${randomBytes(4).toString("hex")}`;

    ctx = {
      a: { tenant: a, admin, session: tokenFor(admin), rows: rowsA },
      b: { tenant: b, rows: rowsB },
      fresh: {
        department: () => ownerPrisma.department.create({ data: { tenantId: a.id, name: unique("fresh-dept") } }),
        designation: () => ownerPrisma.designation.create({ data: { tenantId: a.id, name: unique("fresh-desig") } }),
        legalEntity: () => ownerPrisma.legalEntity.create({ data: { tenantId: a.id, name: unique("fresh-entity") } }),
        branch: () =>
          ownerPrisma.branch.create({ data: { tenantId: a.id, legalEntityId: a.legalEntityId, name: unique("fresh-branch") } }),
        costCentre: () => ownerPrisma.costCentre.create({ data: { tenantId: a.id, code: unique("fresh-cc"), name: "Fresh" } }),
        employeeGroup: (status = "active") => ownerPrisma.employeeGroup.create({ data: { tenantId: a.id, code: unique("fresh-group"), name: unique("Fresh group"), status, createdBy: admin.id } }),
        employee: () => createEmployee(a),
        user: async (role) => (await createUser(a, role)).user,
        invitedUser: async () => (await createUser(a, "employee", { status: "invited" })).user,
        role: () => ownerPrisma.roleDefinition.create({ data: { tenantId: a.id, code: unique("custom"), name: "Custom role" } }),
        userRole: async () => {
          const { user } = await createUser(a, Role.Employee);
          return { user, userRole: await ownerPrisma.userRole.findFirstOrThrow({ where: { userId: user.id } }) };
        },
        notification: () =>
          ownerPrisma.notification.create({
            data: { tenantId: a.id, userId: admin.id, type: "NT-01", category: "approval", title: unique("fresh-notice"), body: "Fresh body" },
          }),
        policyDraft: async () => {
          const branch = await ownerPrisma.branch.create({ data: { tenantId: a.id, legalEntityId: a.legalEntityId, name: unique("fresh-policy-branch") } });
          return ownerPrisma.policyVersion.create({
            data: {
              tenantId: a.id,
              policyType: "employee_id_format",
              scopeType: "branch",
              scopeId: branch.id,
              version: 1,
              effectiveFrom: new Date("2030-01-01T00:00:00.000Z"),
              config: { schemaVersion: 1, prefix: "FRS", separator: "-", padLength: 4, startAt: 1 },
              changeReason: "Fresh draft",
              createdBy: admin.id,
            },
          });
        },
        failedDelivery: async () => {
          const notification = await ownerPrisma.notification.create({
            data: { tenantId: a.id, userId: admin.id, type: "NT-01", category: "approval", title: unique("fresh-failed"), body: "Fresh body" },
          });
          return ownerPrisma.notificationDelivery.create({
            data: { tenantId: a.id, notificationId: notification.id, channel: "email", status: "failed", attempts: 5, lastError: "Connection refused" },
          });
        },
      },
      unique,
    };
    needlesB = leakNeedles(b, rowsB);
    aClient = createClient(server.baseUrl, ctx.a.session);

    sessions.tenant_admin = ctx.a.session;
    sessions.hr = tokenFor((await createUser(a, Role.Hr)).user);
    sessions.manager = tokenFor((await createUser(a, Role.Manager)).user);
    sessions.employee = tokenFor((await createUser(a, Role.Employee)).user);
    sessions.platform_admin = tokenFor(await createPlatformAdmin());
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  const expectNoLeak = (text: string, where: string): void => {
    const leaked = needlesB.filter((needle) => text.includes(needle));
    expect(leaked, `${where} returned tenant B data`).toEqual([]);
  };

  const run = (probe: Probe, variant: SmuggleVariant, method: string) => {
    const request = variant.apply(probe, ctx.b.tenant.id, method);
    return aClient.request<ErrorBody>(method, request.path, { body: request.body, headers: request.headers });
  };

  for (const route of routes) {
    const routeCase = ROUTE_CASES[route.key];
    if (!routeCase) continue; // reported by the manifest test above

    if (routeCase.kind === "tenant" || routeCase.kind === "tenant-session") {
      // A route with no permission is checked exactly like one with a permission: own data works, tenant B's ids are 404.
      const tenantCase: Omit<TenantRouteCase, "kind" | "permission"> = routeCase;

      describe(route.key, () => {
        it("AC-01 own data works, and tenantId in header, query or body is ignored", async () => {
          const before = await snapshotTenant(ctx.b.tenant.id);

          // Variants are independent (each builds its own fresh rows), so they run concurrently.
          await Promise.all(
            SMUGGLE_VARIANTS.map(async (variant) => {
              const probe = await tenantCase.own(ctx);
              const response = await run(probe, variant, route.method);
              const channel = variant.label === "tenantId in the query" ? "query" : variant.label === "tenantId in the body" ? "body" : undefined;
              const expectedStatus = channel ? tenantCase.smuggledInputStatus?.[channel] ?? probe.status : probe.status;
              expect(response.status, `${variant.label}: ${response.text}`).toBe(expectedStatus);
              expectNoLeak(response.text, variant.label);
            }),
          );

          expect(await snapshotTenant(ctx.b.tenant.id), "tenant B's rows changed").toBe(before);
        });

        if (tenantCase.foreign) {
          const foreign = tenantCase.foreign;
          it("AC-01 tenant B's id is a 404 (never 403, never B's data), however tenantId is smuggled", async () => {
            const before = await snapshotTenant(ctx.b.tenant.id);

            await Promise.all(
              SMUGGLE_VARIANTS.map(async (variant) => {
                const response = await run(await foreign(ctx), variant, route.method);
                const channel = variant.label === "tenantId in the query" ? "query" : variant.label === "tenantId in the body" ? "body" : undefined;
                const expectedStatus = channel ? tenantCase.smuggledInputStatus?.[channel] ?? 404 : 404;
                expect(response.status, `${variant.label}: ${response.text}`).toBe(expectedStatus);
                expectNoLeak(response.text, variant.label);
              }),
            );

            expect(await snapshotTenant(ctx.b.tenant.id), "tenant B's rows changed").toBe(before);
          });
        }

        if (tenantCase.foreignRefs) {
          const foreignRefs = tenantCase.foreignRefs;
          it("AC-01 references to tenant B's rows in the body are rejected and change nothing", async () => {
            const before = await snapshotTenant(ctx.b.tenant.id);

            await Promise.all(
              (await foreignRefs(ctx)).map(async (probe) => {
                const response = await run(probe, SMUGGLE_VARIANTS[0]!, route.method);
                expect([400, 404], `${probe.path} ${JSON.stringify(probe.body)} → ${response.text}`).toContain(response.status);
                expectNoLeak(response.text, probe.path);
              }),
            );

            expect(await snapshotTenant(ctx.b.tenant.id), "tenant B's rows changed").toBe(before);
          });
        }

        it("AC-01 anonymous → 401, and a platform admin → 403 (no path into tenant data)", async () => {
          const probe = await tenantCase.own(ctx);
          const anonymous = await createClient(server.baseUrl).request(route.method, probe.path, { body: probe.body });
          expect(anonymous.status).toBe(401);

          const platform = await createClient(server.baseUrl, sessions.platform_admin).request<ErrorBody>(
            route.method,
            probe.path,
            { body: probe.body },
          );
          expect(platform.status).toBe(403);
        });
      });
    } else if (routeCase.kind === "platform") {
      it(`${route.key} (platform) PLT-004 anonymous → 401 and every tenant role → 403`, async () => {
        const path = fillPathParams(route.path);
        const anonymous = await createClient(server.baseUrl).request(route.method, path);
        expect(anonymous.status).toBe(401);

        for (const role of ["tenant_admin", "hr", "manager", "employee"] as const) {
          const response = await createClient(server.baseUrl, sessions[role]).request<ErrorBody>(route.method, path);
          expect(response.status, `${role} on ${route.key}`).toBe(403);
        }
      });
    } else if (routeCase.kind === "session") {
      it(`${route.key} (session) anonymous → 401`, async () => {
        const response = await createClient(server.baseUrl).request(route.method, route.path);
        expect(response.status).toBe(401);
      });
    }
  }
});

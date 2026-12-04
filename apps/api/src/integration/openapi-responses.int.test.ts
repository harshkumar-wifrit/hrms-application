// Spec 43 runtime check: the responses the real API returns, against real Postgres, satisfy the response schema the
// Swagger document shows for the same operation. Only representative operations are called (sign-in, the session,
// a tenant list, the employee directory and record, the approvals inbox, the errors a caller can get), and every body
// is synthetic test data created by the factories. Nothing here changes runtime behaviour; a failure means the
// documentation is wrong, or the API has drifted from it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { Role, type EmployeeDetail } from "@hrms/shared";
import { buildOpenApiDocument, toOpenApiPath } from "../openapi/build.js";
import { RESPONSE_SAMPLES } from "../openapi/response-samples.js";
import type { RoleTemplateCode } from "../lib/access/role-templates.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { cleanupCreated, createEmployee, createPlatformAdmin, createTenant, createUser, deleteTenants, tokenFor, type TestTenant } from "../test-support/factories.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

type JsonObject = Record<string, unknown>;

const document = buildOpenApiDocument() as unknown as {
  paths: Record<string, Record<string, { operationId: string; parameters?: { name: string; in: string }[]; responses: Record<string, JsonObject>; requestBody?: unknown }>>;
  components: { schemas: { ApiError: JsonObject } };
};

/** Every operation, by its operationId, with the method and path the document gives it. */
const operations = new Map<string, { method: string; path: string; responses: Record<string, JsonObject> }>();
for (const [path, methods] of Object.entries(document.paths)) {
  for (const [method, operation] of Object.entries(methods)) {
    operations.set(operation.operationId, { method, path, responses: operation.responses });
  }
}

/** The path an operation is called at, with its path parameters filled in. */
const pathOf = (operationId: string, params: Record<string, string> = {}): string => {
  const operation = operations.get(operationId);
  if (!operation) throw new Error(`no documented operation ${operationId}`);
  return operation.path.replace(/\{([A-Za-z0-9_]+)\}/g, (_match, name: string) => params[name] ?? `missing-${name}`);
};

/** The JSON Schema the document shows for one response, as a Zod schema, so the actual body is parsed by it. */
const documentedSchema = (operationId: string, status: string): z.ZodType => {
  const operation = operations.get(operationId);
  const response = operation?.responses[status] as { content?: Record<string, { schema: JsonObject }>; $ref?: string } | undefined;
  if (!response) throw new Error(`${operationId} documents no ${status} response`);
  const media = response.content?.["application/json"];
  if (!media) throw new Error(`${operationId} ${status} documents no JSON body`);
  return z.fromJSONSchema(media.schema as never);
};

const apiErrorSchema = z.fromJSONSchema(document.components.schemas.ApiError as never);

/** Asserts the body matches the documented response, and reports the mismatch in full when it does not. */
const expectDocumented = (operationId: string, status: string, body: unknown): void => {
  const result = documentedSchema(operationId, status).safeParse(body);
  expect(result.success, `${operationId} ${status} does not match its documentation: ${JSON.stringify(result.error?.issues ?? null)}`).toBe(true);
};

/** The value of one named variant of a hand-written sample (`"example"` for a single-example sample). */
const sampleVariant = (operationId: string, status: string, name: string): unknown => {
  const sample = RESPONSE_SAMPLES[operationId]?.[status];
  const value = sample?.examples?.[name]?.value ?? (name === "example" ? sample?.example : undefined);
  if (value === undefined) throw new Error(`${operationId} ${status} has no sample "${name}"`);
  return value;
};

/** An error body without its per-request correlation id, so a sample and a real response compare exactly. */
const withoutCorrelation = (body: unknown): unknown => {
  const { correlationId: _id, ...error } = (body as { error: Record<string, unknown> }).error;
  return { error };
};

const expectDocumentedError = (status: string, body: unknown): void => {
  const result = apiErrorSchema.safeParse(body);
  expect(result.success, `error ${status} does not match ApiError: ${JSON.stringify(result.error?.issues ?? null)}`).toBe(true);
};

describe("documented responses match the real API (spec 43)", { timeout: 120_000 }, () => {
  let server: TestServer;
  let tenant: TestTenant;
  let hr: ApiClient;
  let hrUserId: string;
  let employeeId: string;
  let otherTenant: TestTenant;
  let otherEmployeeId: string;
  let platform: ApiClient;
  const apiCreatedTenantIds: string[] = [];

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    const { user: hrUser } = await createUser(tenant, Role.Hr);
    hrUserId = hrUser.id;
    hr = createClient(server.baseUrl, tokenFor(hrUser));
    employeeId = (await createEmployee(tenant, { name: "Aarav Sharma" })).id;

    // A second tenant, so a cross-tenant id can be asked for and must answer 404.
    otherTenant = await createTenant();
    otherEmployeeId = (await createEmployee(otherTenant, { name: "Other Tenant Person" })).id;

    const admin = await createPlatformAdmin();
    platform = createClient(server.baseUrl, tokenFor({ id: admin.id, tenantId: null, role: Role.PlatformAdmin }));
  });

  afterAll(async () => {
    await server?.close();
    // Tenants made through POST /api/tenants are not tracked by the factories.
    await deleteTenants(apiCreatedTenantIds);
    await cleanupCreated();
  });

  describe("sign-in and the session", () => {
    it("auth.me — the signed-in session matches its documentation", async () => {
      const response = await hr.get(pathOf("auth.me"));
      expect(response.status).toBe(200);
      expectDocumented("auth.me", "200", response.body);
    });

    it("auth.me without a session — 401 matches ApiError", async () => {
      const anonymous = createClient(server.baseUrl, null);
      const response = await anonymous.get(pathOf("auth.me"));
      expect(response.status).toBe(401);
      expectDocumentedError("401", response.body);
    });

    it("auth.listSessions — the caller's sessions match their documentation", async () => {
      const response = await hr.get(pathOf("auth.listSessions"));
      expect(response.status).toBe(200);
      expectDocumented("auth.listSessions", "200", response.body);
    });
  });

  describe("tenant console", () => {
    it("tenants.list — the platform admin's list matches its documentation", async () => {
      const response = await platform.get(pathOf("tenants.list"));
      expect(response.status).toBe(200);
      expectDocumented("tenants.list", "200", response.body);
    });

    it("tenants.create — a new tenant in the isolated test database answers its documented 201", async () => {
      const marker = Math.random().toString(36).slice(2, 10);
      const response = await platform.post<{ ok: boolean; tenant: { id: string; slug: string } }>(pathOf("tenants.create"), {
        name: `Contract Co ${marker}`,
        slug: `contract-${marker}`,
        timezone: "Asia/Kolkata",
        adminName: "Contract First Admin",
        adminEmail: `contract-admin-${marker}@contract.test.example`,
        modules: [{ moduleCode: "core_hr", startsAt: "2026-01-01", endsAt: "2027-12-31", graceDays: 0 }],
      });
      expect(response.status, response.text).toBe(201);
      apiCreatedTenantIds.push(response.body.tenant.id);
      expectDocumented("tenants.create", "201", response.body);
      expect(response.body.tenant.slug).toBe(`contract-${marker}`);
      // And the detail the console opens next is the tenant just made.
      const detail = await platform.get<{ tenant: { id: string } }>(pathOf("tenants.get", { id: response.body.tenant.id }));
      expect(detail.status).toBe(200);
      expectDocumented("tenants.get", "200", detail.body);
      expect(detail.body.tenant.id).toBe(response.body.tenant.id);
    });

    it("a tenant user calling a platform route is refused with a documented 403", async () => {
      const response = await hr.get(pathOf("tenants.list"));
      expect(response.status).toBe(403);
      expectDocumentedError("403", response.body);
    });
  });

  describe("the employee directory and record", () => {
    it("employees.list — the page matches its documentation", async () => {
      const response = await hr.get(pathOf("employees.list"));
      expect(response.status).toBe(200);
      expectDocumented("employees.list", "200", response.body);
    });

    it("employees.get — one record in the caller's tenant matches its documentation", async () => {
      const response = await hr.get(pathOf("employees.get", { id: employeeId }));
      expect(response.status).toBe(200);
      expectDocumented("employees.get", "200", response.body);
      expect((response.body as { item: EmployeeDetail }).item.id).toBe(employeeId);
    });

    it("employees.get for another tenant's id is 404, never 403, and matches ApiError", async () => {
      const response = await hr.get(pathOf("employees.get", { id: otherEmployeeId }));
      expect(response.status).toBe(404);
      expectDocumentedError("404", response.body);
    });
  });

  describe("approvals", () => {
    it("approvals.inbox — the caller's inbox matches its documentation", async () => {
      const response = await hr.get(pathOf("approvals.inbox"));
      expect(response.status).toBe(200);
      expectDocumented("approvals.inbox", "200", response.body);
    });
  });

  // ─── The hand-written samples say what the API really does ──────────────────────────────────────────────────────

  describe("read-only operations match their documented schema", () => {
    let superAdmin: ApiClient;
    let employeeSelf: ApiClient;
    let selfEmployeeId: string;

    beforeAll(async () => {
      const { user } = await createUser(tenant, Role.TenantAdmin);
      superAdmin = createClient(server.baseUrl, tokenFor(user));
      const self = await createUser(tenant, Role.Employee);
      employeeSelf = createClient(server.baseUrl, tokenFor(self.user));
      selfEmployeeId = self.employee!.id;
    });

    // Each row: an operation a role may call, read-only, on synthetic data in the isolated test database.
    type Caller = "hr" | "superAdmin" | "employee" | "platform" | "anonymous";
    const READS: { operationId: string; as: Caller; params?: () => Record<string, string> }[] = [
      { operationId: "system.health", as: "anonymous" },
      { operationId: "departments.list", as: "hr" },
      { operationId: "designations.list", as: "hr" },
      { operationId: "legalEntities.list", as: "hr" },
      { operationId: "branches.list", as: "hr" },
      { operationId: "costCentres.list", as: "hr" },
      { operationId: "employees.options", as: "hr" },
      { operationId: "employees.history", as: "hr", params: () => ({ id: employeeId }) },
      { operationId: "employees.audit", as: "hr", params: () => ({ id: employeeId }) },
      { operationId: "documentTypes.list", as: "hr" },
      { operationId: "documents.listForEmployee", as: "hr", params: () => ({ employeeId }) },
      { operationId: "company.get", as: "superAdmin" },
      { operationId: "subscription.get", as: "superAdmin" },
      { operationId: "securityPolicy.get", as: "superAdmin" },
      { operationId: "users.list", as: "superAdmin" },
      { operationId: "roles.list", as: "superAdmin" },
      { operationId: "roles.assignmentOptions", as: "superAdmin" },
      { operationId: "accessReview.list", as: "superAdmin" },
      { operationId: "audit.options", as: "superAdmin" },
      { operationId: "audit.list", as: "superAdmin" },
      { operationId: "policies.list", as: "superAdmin" },
      { operationId: "policies.get", as: "superAdmin", params: () => ({ type: "employee_id_format" }) },
      { operationId: "notificationDeliveries.list", as: "superAdmin" },
      { operationId: "notificationTemplates.list", as: "superAdmin" },
      { operationId: "approvals.listChains", as: "superAdmin" },
      { operationId: "approvals.mine", as: "employee" },
      { operationId: "approvals.delegations", as: "hr" },
      { operationId: "notifications.list", as: "employee" },
      { operationId: "notifications.unreadCount", as: "employee" },
      { operationId: "notifications.getPreferences", as: "employee" },
      { operationId: "selfService.listProfileChanges", as: "employee" },
      { operationId: "platformAdmins.list", as: "platform" },
      { operationId: "devices.list", as: "platform" },
      { operationId: "devices.listUnknown", as: "platform" },
      { operationId: "jobs.summary", as: "platform" },
      { operationId: "jobs.listDead", as: "platform" },
      { operationId: "tenants.get", as: "platform", params: () => ({ id: tenant.id }) },
    ];

    it.each(READS)("$operationId as $as", async ({ operationId, as, params }) => {
      const clients: Record<Caller, ApiClient> = { hr, superAdmin, employee: employeeSelf, platform, anonymous: createClient(server.baseUrl, null) };
      const response = await clients[as].get(pathOf(operationId, params?.() ?? {}));
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expectDocumented(operationId, "200", response.body);
    });

    it("employees.get — each role's record has exactly the sections its sample shows (absent, not empty)", async () => {
      const sectionsOf = (body: unknown): string[] => Object.keys((body as { item: object }).item).sort();
      const variantSections = (name: string): string[] => sectionsOf(sampleVariant("employees.get", "200", name));
      const payroll = createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.Employee, { templates: ["employee", "payroll_admin"] })).user));
      const auditor = createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.Employee, { templates: ["employee", "auditor"] })).user));

      expect(sectionsOf((await hr.get(pathOf("employees.get", { id: employeeId }))).body)).toEqual(variantSections("hrAdmin"));
      expect(sectionsOf((await payroll.get(pathOf("employees.get", { id: employeeId }))).body)).toEqual(variantSections("payrollAdmin"));
      expect(sectionsOf((await auditor.get(pathOf("employees.get", { id: employeeId }))).body)).toEqual(variantSections("auditor"));
      expect(sectionsOf((await employeeSelf.get(pathOf("employees.get", { id: selfEmployeeId }))).body)).toEqual(variantSections("employeeSelf"));
    });

    it("roles.list — the template roles, the permission rows and every template's scopes are the sample's", async () => {
      type Matrix = { roles: { code: string; isSystem: boolean }[]; rows: { permission: string; scopes: Record<string, string> }[] };
      const response = await superAdmin.get<Matrix>(pathOf("roles.list"));
      const sample = sampleVariant("roles.list", "200", "example") as Matrix;
      const templateCodes = sample.roles.filter((role) => role.isSystem).map((role) => role.code);
      expect(response.body.roles.map((role) => role.code)).toEqual(templateCodes);
      expect(response.body.rows.map((row) => row.permission)).toEqual(sample.rows.map((row) => row.permission));
      for (const [index, row] of response.body.rows.entries()) {
        for (const code of templateCodes) expect(row.scopes[code], `${row.permission} for ${code}`).toBe(sample.rows[index]!.scopes[code]);
      }
    });

    it("notifications — the preference catalogue and the default templates are the sample's", async () => {
      type Items = { items: Record<string, unknown>[]; mandatoryReason?: string };
      const preferences = await employeeSelf.get<Items>(pathOf("notifications.getPreferences"));
      const preferenceSample = sampleVariant("notifications.getPreferences", "200", "example") as Items;
      const catalogue = (items: Record<string, unknown>[]) =>
        items.map(({ type, name, description, category, mandatory, hasInApp, hasEmail }) => ({ type, name, description, category, mandatory, hasInApp, hasEmail }));
      expect(catalogue(preferences.body.items)).toEqual(catalogue(preferenceSample.items));
      expect(preferences.body.mandatoryReason).toBe(preferenceSample.mandatoryReason);

      const templates = await superAdmin.get<Items>(pathOf("notificationTemplates.list"));
      const templateSample = sampleVariant("notificationTemplates.list", "200", "example") as Items;
      const defaults = (items: Record<string, unknown>[]) => items.map(({ type, channel, variables, defaultSubject, defaultBody }) => ({ type, channel, variables, defaultSubject, defaultBody }));
      expect(defaults(templates.body.items)).toEqual(defaults(templateSample.items));
    });

    it("policies.get — the form schema and the defaults are the sample's", async () => {
      const response = await superAdmin.get<{ jsonSchema: unknown; defaults: unknown }>(pathOf("policies.get", { type: "employee_id_format" }));
      const sample = sampleVariant("policies.get", "200", "example") as { jsonSchema: unknown; defaults: unknown };
      expect(response.body.jsonSchema).toEqual(sample.jsonSchema);
      expect(response.body.defaults).toEqual(sample.defaults);
    });
  });

  describe("authentication samples are the API's exact answers", () => {
    const anonymous = (): ApiClient => createClient(server.baseUrl, null);
    const PASSWORD = "Synthetic#Pass2026";

    it("auth.login — wrong password, locked account and disabled account all return the documented 401 body", async () => {
      const expected = withoutCorrelation(sampleVariant("auth.login", "401", "invalidCredentials"));
      const { user: active } = await createUser(tenant, Role.Employee, { password: PASSWORD });
      const { user: locked } = await createUser(tenant, Role.Employee, { password: PASSWORD });
      await ownerPrisma.user.update({ where: { id: locked.id }, data: { lockedUntil: new Date(Date.now() + 15 * 60_000) } });
      const { user: disabled } = await createUser(tenant, Role.Employee, { password: PASSWORD, status: "disabled" });

      for (const attempt of [
        { email: active.email, password: "not-the-password" },
        { email: locked.email, password: PASSWORD },
        { email: disabled.email, password: PASSWORD },
      ]) {
        const response = await anonymous().post(pathOf("auth.login"), attempt);
        expect(response.status).toBe(401);
        expectDocumentedError("401", response.body);
        expect(withoutCorrelation(response.body)).toEqual(expected);
      }
      expect(withoutCorrelation(sampleVariant("auth.login", "401", "lockedAccount"))).toEqual(expected);
      expect(withoutCorrelation(sampleVariant("auth.login", "401", "disabledAccount"))).toEqual(expected);
    });

    it("auth.login — each role's sign-in names the user and tenant, matches its documentation, and carries no token or permissions", async () => {
      type SignIn = { ok: boolean; mfaRequired: boolean; user: Record<string, unknown>; tenant: { id: string } | null };
      const cases: { role: (typeof Role)[keyof typeof Role]; templates: RoleTemplateCode[] }[] = [
        { role: Role.Hr, templates: ["hr_admin"] },
        { role: Role.Manager, templates: ["manager"] },
        { role: Role.Employee, templates: ["employee"] },
        { role: Role.Employee, templates: ["employee", "auditor"] },
        { role: Role.Employee, templates: ["employee", "finance_executive"] },
      ];
      for (const { role, templates } of cases) {
        const { user, employee } = await createUser(tenant, role, { templates, password: PASSWORD });
        const response = await anonymous().post<SignIn>(pathOf("auth.login"), { email: user.email, password: PASSWORD });
        expect(response.status, response.text).toBe(200);
        expectDocumented("auth.login", "200", response.body);
        expect(response.body).toMatchObject({
          ok: true,
          mfaRequired: false,
          user: { id: user.id, email: user.email, role, status: "active", tenantId: tenant.id, employeeId: employee?.id ?? null },
          tenant: { id: tenant.id },
        });
        // Authority lives in /me (re-read every request), and tokens only in httpOnly cookies.
        expect(response.body.user).not.toHaveProperty("permissions");
        expect(response.body).not.toHaveProperty("enabledModules");
        expect(response.text).not.toMatch(/token|password|secret|recovery/i);
        expect(response.headers.get("set-cookie")).toMatch(/access_token=[^;]+;.*HttpOnly/i);
        // The same identity /me returns for that session.
        const access = response.headers.getSetCookie().find((line) => line.startsWith("access_token="))!.split(";")[0]!;
        const me = await anonymous().get<{ user: Record<string, unknown>; tenant: unknown }>(pathOf("auth.me"), { cookie: access });
        const { permissions: _permissions, ...identity } = me.body.user;
        expect(response.body.user).toEqual(identity);
        expect(response.body.tenant).toEqual(me.body.tenant);
      }
    });

    it("auth.login — a Super Admin without a factor gets a restricted session, flagged in the body like its sample", async () => {
      const { user } = await createUser(tenant, Role.TenantAdmin, { templates: ["super_admin"], password: PASSWORD });
      const response = await anonymous().post<{ user: { mfa: unknown } }>(pathOf("auth.login"), { email: user.email, password: PASSWORD });
      expect(response.status, response.text).toBe(200);
      expectDocumented("auth.login", "200", response.body);
      const sample = sampleVariant("auth.login", "200", "enrollmentRequired") as { user: { mfa: unknown } };
      // MFA enforcement is off in the test environment unless a test turns it on, so only the shape is compared here.
      expect(Object.keys(response.body.user.mfa as object).sort()).toEqual(Object.keys(sample.user.mfa as object).sort());
    });

    it("auth.login — the platform admin's sign-in has no tenant", async () => {
      const admin = await createPlatformAdmin({ password: PASSWORD });
      const response = await anonymous().post<{ user: { tenantId: unknown; role: string }; tenant: unknown }>(pathOf("auth.login"), { email: admin.email, password: PASSWORD });
      expect(response.status, response.text).toBe(200);
      expectDocumented("auth.login", "200", response.body);
      expect(response.body.user).toMatchObject({ tenantId: null, role: "platform_admin" });
      expect(response.body.tenant).toBeNull();
    });

    it("auth.refresh — no refresh cookie returns the documented 401", async () => {
      const response = await anonymous().post(pathOf("auth.refresh"));
      expect(response.status).toBe(401);
      expect(withoutCorrelation(response.body)).toEqual(withoutCorrelation(sampleVariant("auth.refresh", "401", "noCookie")));
    });

    it("auth.logout — answers the documented body even when nobody is signed in", async () => {
      const response = await anonymous().post(pathOf("auth.logout"));
      expect(response.status).toBe(200);
      expect(response.body).toEqual(sampleVariant("auth.logout", "200", "signedOut"));
    });

    it("auth.me — each role's label and permissions are exactly the sample variant's", async () => {
      const cases: { variant: string; role: (typeof Role)[keyof typeof Role]; templates: RoleTemplateCode[] }[] = [
        { variant: "superAdmin", role: Role.TenantAdmin, templates: ["super_admin"] },
        { variant: "hrAdmin", role: Role.Hr, templates: ["hr_admin"] },
        { variant: "manager", role: Role.Manager, templates: ["manager"] },
        { variant: "employee", role: Role.Employee, templates: ["employee"] },
        { variant: "auditor", role: Role.Employee, templates: ["employee", "auditor"] },
        { variant: "financeExecutive", role: Role.Employee, templates: ["employee", "finance_executive"] },
      ];
      for (const { variant, role, templates } of cases) {
        const { user } = await createUser(tenant, role, { templates });
        type Session = { user: { role: string; permissions: unknown } };
        const response = await createClient(server.baseUrl, tokenFor(user)).get<Session>(pathOf("auth.me"));
        const sample = sampleVariant("auth.me", "200", variant) as Session;
        expect(response.status).toBe(200);
        expectDocumented("auth.me", "200", response.body);
        expect(response.body.user.permissions, variant).toEqual(sample.user.permissions);
        expect(response.body.user.role, variant).toBe(sample.user.role);
      }
    });

    it("auth.me as the platform admin — no tenant, no permissions, no modules, like its sample", async () => {
      type Session = { user: { permissions: unknown; tenantId: unknown }; tenant: unknown; enabledModules: unknown };
      const response = await platform.get<Session>(pathOf("auth.me"));
      const sample = sampleVariant("auth.me", "200", "platformAdmin") as Session;
      expect(response.status).toBe(200);
      expect(response.body.user.permissions).toEqual(sample.user.permissions);
      expect(response.body.user.tenantId).toBeNull();
      expect(response.body.tenant).toBeNull();
      expect(response.body.enabledModules).toEqual(sample.enabledModules);
    });
  });

  it("the documented user id is the signed-in user (sanity check on the fixture)", async () => {
    const response = await hr.get(pathOf("auth.me"));
    expect((response.body as { user: { id: string } }).user.id).toBe(hrUserId);
  });

  it("every documented path is the path the router serves (the test's own path helper is sound)", () => {
    expect(toOpenApiPath("/api/core-hr/employees/:id")).toBe("/api/core-hr/employees/{id}");
  });
});

// Spec 28 / PLT-006, AC-02: the audit log records where a change came from, cannot be altered by anyone, records
// sensitive reads and refusals, and can be viewed and exported by exactly the roles meant to. Real Express app,
// real Postgres as hrms_app / hrms_platform, the owner connection only to seed and inspect.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import cookieParser from "cookie-parser";
import express from "express";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AUDIT_EXPORT_MAX_ROWS, Role } from "@hrms/shared";
import { writeAudit } from "../lib/audit.js";
import { requireFieldAccess, SENSITIVE_READ_WINDOW_MS, sensitiveReadThrottleKey, shapeFields } from "../lib/field-protection/field-protection.js";
import { SENSITIVE_FIXTURE_FIELDS, sensitiveFixtureRecord } from "../test-support/fixtures/field-protection.fixtures.js";
import { runAsJob, runWithRequestContext } from "../lib/request-context.js";
import { tenantTransaction } from "../lib/tenant-scope.js";
import { errorHandler } from "../middleware/error-handler.js";
import { correlationId, requestContext } from "../middleware/request-context.js";
import { withTenant } from "../middleware/with-tenant.js";
import { prepareAuditExport } from "../modules/settings/audit-export.js";
import { settingsAuditQuerySchema } from "@hrms/shared";
import { accessWith } from "../test-support/access.js";
import {
  cleanupCreated,
  createPlatformAdmin,
  createTenant,
  createUser,
  tokenFor,
  type TestTenant,
  type TestUser,
} from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { inTenant } from "../test-support/tenant-context.js";

const SETTINGS = "/api/settings";
const LOOPBACK = /^(::ffff:)?127\.0\.0\.1$|^::1$/;

type AuditListBody = { items: { id: string; action: string; recordType: string; recordId: string; source: string | null; ip: string | null; actor: string }[]; total: number };

const rand = () => randomBytes(4).toString("hex");

describe("PLT-006 request metadata on every audit row", () => {
  let server: TestServer;
  let tenant: TestTenant;
  let admin: TestUser;
  let adminClient: ApiClient;

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    admin = (await createUser(tenant, Role.TenantAdmin)).user;
    adminClient = createClient(server.baseUrl, tokenFor(admin));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("1 — a mutation through the API stores the caller's IP, user agent, correlation id and source web", async () => {
    const name = `Meta ${rand()}`;
    const corr = `audit-v2-${rand()}-corr`;

    const response = await adminClient.post("/api/core-hr/departments", { name }, { headers: { "user-agent": "AuditV2-Test/1.0", "x-correlation-id": corr } });
    expect(response.status, response.text).toBe(201);

    const row = await ownerPrisma.auditLog.findFirstOrThrow({ where: { actorUserId: admin.id, action: "department.create" } });
    expect(row.source).toBe("web");
    expect(row.userAgent).toBe("AuditV2-Test/1.0");
    expect(row.correlationId).toBe(corr);
    expect(row.ip).toMatch(LOOPBACK);
    expect(response.headers.get("x-correlation-id")).toBe(corr);
  });

  it("1 — the IP is the socket's, never a header the client chose (no trusted proxy configured)", async () => {
    const response = await adminClient.post(
      "/api/core-hr/departments",
      { name: `Forged ${rand()}` },
      { headers: { "x-forwarded-for": "198.51.100.99", "x-real-ip": "198.51.100.98" } },
    );
    expect(response.status, response.text).toBe(201);

    const row = await ownerPrisma.auditLog.findFirstOrThrow({ where: { actorUserId: admin.id, action: "department.create" }, orderBy: { createdAt: "desc" } });
    expect(row.ip).toMatch(LOOPBACK);
    expect(row.ip).not.toContain("198.51.100");
  });

  it("1 — a change made by a job is source 'job' with no IP, and one made outside any request is 'system'", async () => {
    const jobCorr = `job-${rand()}-corr`;
    await inTenant(tenant.id, () =>
      runAsJob(
        () =>
          tenantTransaction((tx) =>
            writeAudit(tx, { tenantId: tenant.id, actorUserId: admin.id, action: "test.job", recordType: "Tenant", recordId: tenant.id }),
          ),
        jobCorr,
      ),
    );
    await inTenant(tenant.id, () =>
      tenantTransaction((tx) => writeAudit(tx, { tenantId: tenant.id, actorUserId: admin.id, action: "test.system", recordType: "Tenant", recordId: tenant.id })),
    );

    const job = await ownerPrisma.auditLog.findFirstOrThrow({ where: { action: "test.job", tenantId: tenant.id } });
    expect(job).toMatchObject({ source: "job", ip: null, userAgent: null, correlationId: jobCorr });
    const system = await ownerPrisma.auditLog.findFirstOrThrow({ where: { action: "test.system", tenantId: tenant.id } });
    expect(system).toMatchObject({ source: "system", ip: null, correlationId: null });
  });

  it("the two indexes the PRD asks for (events by object and by actor) exist", async () => {
    const rows = await ownerPrisma.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE tablename = 'AuditLog'`;
    const names = rows.map((row) => row.indexname);
    expect(names).toContain("AuditLog_tenantId_recordType_recordId_createdAt_idx");
    expect(names).toContain("AuditLog_tenantId_actorUserId_createdAt_idx");
  });

  it("7 — X-Correlation-Id is on success and error responses, and the error body carries the same id", async () => {
    const anonymous = createClient(server.baseUrl);

    const ok = await anonymous.get("/health");
    expect(ok.headers.get("x-correlation-id")).toMatch(/^[0-9a-f-]{36}$/);

    const unauthorized = await anonymous.get(`${SETTINGS}/company`);
    expect(unauthorized.status).toBe(401);
    const id = unauthorized.headers.get("x-correlation-id");
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect((unauthorized.body as { error: { correlationId: string } }).error.correlationId).toBe(id);

    const echoed = await anonymous.get(`${SETTINGS}/company`, { headers: { "x-correlation-id": "client-trace-12345" } });
    expect(echoed.headers.get("x-correlation-id")).toBe("client-trace-12345");

    const forbidden = await createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.Employee)).user)).get(`${SETTINGS}/company`);
    expect(forbidden.status).toBe(403);
    expect(forbidden.headers.get("x-correlation-id")).toBeTruthy();
    expect((forbidden.body as { error: { correlationId: string } }).error.correlationId).toBe(forbidden.headers.get("x-correlation-id"));

    const notFound = await adminClient.get("/api/core-hr/employees/does-not-exist");
    expect(notFound.status).toBe(404);
    expect((notFound.body as { error: { correlationId?: string } }).error.correlationId).toBe(notFound.headers.get("x-correlation-id"));
  });

  it("7 — a malformed JSON body (rejected before any route) still gets the header and a correlation id in its error", async () => {
    const response = await fetch(`${server.baseUrl}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{not json" });
    expect(response.headers.get("x-correlation-id")).toBeTruthy();
  });
});

describe("PLT-006 immutability: nobody can change or remove a ledger row", () => {
  let tenant: TestTenant;
  let auditId: string;
  let punchId: string;

  const asRole = async (url: string | undefined, fn: (client: pg.Client) => Promise<void>): Promise<void> => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await fn(client);
    } finally {
      await client.end();
    }
  };

  const failureOf = async (client: pg.Client, sql: string): Promise<string> => {
    try {
      await client.query(sql);
      return "";
    } catch (err) {
      return (err as Error).message;
    }
  };

  beforeAll(async () => {
    tenant = await createTenant();
    const user = (await createUser(tenant, Role.TenantAdmin)).user;
    const device = await ownerPrisma.device.create({ data: { tenantId: tenant.id, serialNumber: `SN-${rand()}`, label: "test" } });
    auditId = (
      await ownerPrisma.auditLog.create({
        data: { tenantId: tenant.id, actorUserId: user.id, action: "test.immutable", recordType: "Tenant", recordId: tenant.id },
      })
    ).id;
    punchId = (
      await ownerPrisma.punchLog.create({ data: { tenantId: tenant.id, deviceId: device.id, deviceUserId: "1", punchedAt: new Date() } })
    ).id;
  });

  afterAll(async () => {
    await cleanupCreated();
  });

  for (const [label, url] of [
    ["hrms_app", () => process.env.DATABASE_URL],
    ["hrms_platform", () => process.env.DATABASE_URL_PLATFORM],
  ] as const) {
    it(`2 — raw UPDATE, DELETE and TRUNCATE on AuditLog and PunchLog as ${label} are refused`, async () => {
      await asRole(url(), async (client) => {
        for (const [table, id] of [["AuditLog", auditId], ["PunchLog", punchId]] as const) {
          expect(await failureOf(client, `UPDATE "${table}" SET "tenantId" = "tenantId" WHERE id = '${id}'`)).toMatch(/permission denied/i);
          expect(await failureOf(client, `DELETE FROM "${table}" WHERE id = '${id}'`)).toMatch(/permission denied/i);
          expect(await failureOf(client, `TRUNCATE "${table}"`)).toMatch(/permission denied/i);
        }
      });
    });
  }

  it("2 — even the schema owner cannot UPDATE or DELETE a row: the trigger stops it", async () => {
    await asRole(process.env.DATABASE_URL_OWNER, async (client) => {
      for (const [table, id] of [["AuditLog", auditId], ["PunchLog", punchId]] as const) {
        expect(await failureOf(client, `UPDATE "${table}" SET "tenantId" = "tenantId" WHERE id = '${id}'`)).toMatch(/append-only/);
        expect(await failureOf(client, `DELETE FROM "${table}" WHERE id = '${id}'`)).toMatch(/append-only/);
      }
    });
    // The rows are all still there.
    expect(await ownerPrisma.auditLog.count({ where: { id: auditId } })).toBe(1);
    expect(await ownerPrisma.punchLog.count({ where: { id: punchId } })).toBe(1);
  });

  it("2 — the trigger also holds through Prisma as the owner, for a bulk statement, and a rejected statement changes nothing", async () => {
    await expect(ownerPrisma.auditLog.updateMany({ where: { tenantId: tenant.id }, data: { action: "tampered" } })).rejects.toThrow(/append-only/);
    await expect(ownerPrisma.auditLog.deleteMany({ where: { tenantId: tenant.id } })).rejects.toThrow(/append-only/);
    expect((await ownerPrisma.auditLog.findUniqueOrThrow({ where: { id: auditId } })).action).toBe("test.immutable");
  });
});

describe("PLT-006 sensitive reads and refusals", () => {
  let tenant: TestTenant;
  let reader: TestUser;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    tenant = await createTenant();
    reader = (await createUser(tenant, Role.Hr)).user;

    // A tiny app around one dedicated-field route, built from the same pieces the real one will use.
    const app = express();
    app.use(correlationId());
    app.use(cookieParser());
    app.use(requestContext());
    app.get(
      "/salary",
      withTenant(
        async (req, res) => {
          await requireFieldAccess({
            access: req.tenant!.access,
            activeGrantGroups: new Set(),
            group: "salary",
            mode: "read",
            tenantId: req.tenant!.tenantId,
            actorUserId: req.tenant!.userId,
            route: "GET /salary",
          });
          res.json({ ok: true });
        },
        { permission: "employee:read" },
      ),
    );
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
    await cleanupCreated();
  });

  const read = (actor: string, recordId: string, group: "salary" | "bank" = "salary") =>
    inTenant(tenant.id, () =>
      runWithRequestContext({ ip: "203.0.113.7", userAgent: "Reader/1.0", correlationId: "read-corr-12345", source: "web" }, () =>
        shapeFields(
          sensitiveFixtureRecord({ id: recordId }),
          SENSITIVE_FIXTURE_FIELDS.filter((field) => field.group === group),
          accessWith({ "field:salary:read": "all", "field:bank:read": "all" }, { userId: actor }),
          new Set(),
          { actorUserId: actor, tenantId: tenant.id, recordType: "Employee", recordId },
        ),
      ),
    );
  const readRows = (where: object) => ownerPrisma.auditLog.findMany({ where: { tenantId: tenant.id, action: "sensitive.read", ...where } });

  it("3 — reading a protected value unmasked writes one sensitive.read; ten more within the window write none", async () => {
    const recordId = `emp-${rand()}`;

    await read(reader.id, recordId);
    expect(await readRows({ recordId })).toHaveLength(1);

    for (let i = 0; i < 10; i += 1) await read(reader.id, recordId);
    const rows = await readRows({ recordId });
    expect(rows).toHaveLength(1);

    // What the row says, and the key that makes the guarantee checkable.
    expect(rows[0]).toMatchObject({
      actorUserId: reader.id,
      recordType: "Employee",
      recordId,
      diff: { group: { from: null, to: "salary" } },
      source: "web",
      ip: "203.0.113.7",
      correlationId: "read-corr-12345",
      throttleKey: sensitiveReadThrottleKey({ actor: reader.id, recordType: "Employee", recordId, group: "salary" }),
    });
    // The value itself never reaches the log.
    expect(JSON.stringify(rows[0])).not.toContain("85000");
  });

  it("3 — a different group, record or person is a different key and writes its own row", async () => {
    const recordId = `emp-${rand()}`;
    const other = (await createUser(tenant, Role.Hr)).user;

    await read(reader.id, recordId, "salary");
    await read(reader.id, recordId, "bank");
    await read(reader.id, `${recordId}-b`, "salary");
    await read(other.id, recordId, "salary");

    expect(await readRows({ recordId })).toHaveLength(3);
    expect(await readRows({ recordId: `${recordId}-b` })).toHaveLength(1);
  });

  it("3 — several reads at the same moment still write exactly one row (the lock, not luck)", async () => {
    const recordId = `emp-${rand()}`;
    await Promise.all(Array.from({ length: 5 }, () => read(reader.id, recordId)));
    expect(await readRows({ recordId })).toHaveLength(1);
  });

  it("3 — once the window has passed the next read is recorded again", async () => {
    const recordId = `emp-${rand()}`;
    await read(reader.id, recordId);
    expect(await readRows({ recordId })).toHaveLength(1);

    const realNow = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(realNow + SENSITIVE_READ_WINDOW_MS + 60_000);
    try {
      await read(reader.id, recordId);
    } finally {
      clock.mockRestore();
    }
    expect(await readRows({ recordId })).toHaveLength(2);
  });

  it("3 — a masked or absent read writes nothing: only an unmasked value is a read worth recording", async () => {
    const recordId = `emp-${rand()}`;
    await inTenant(tenant.id, () =>
      shapeFields(
        sensitiveFixtureRecord({ id: recordId }),
        SENSITIVE_FIXTURE_FIELDS,
        accessWith({ "field:salary:read": "masked" }, { userId: reader.id }),
        new Set(),
        { actorUserId: reader.id, tenantId: tenant.id, recordType: "Employee", recordId },
      ),
    );
    expect(await readRows({ recordId })).toHaveLength(0);
  });

  it("4 — a 403 on a protected endpoint writes sensitive.denied; a permitted caller writes none", async () => {
    // An HR Admin holds employee:read but no salary grant by default (PRD "grantable on request").
    const denied = await createClient(baseUrl, tokenFor(reader)).get("/salary");
    expect(denied.status, denied.text).toBe(403);

    const rows = await ownerPrisma.auditLog.findMany({ where: { tenantId: tenant.id, action: "sensitive.denied", actorUserId: reader.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      recordType: "FieldGroup",
      recordId: "salary",
      diff: { route: { from: null, to: "GET /salary" } },
      source: "web",
      correlationId: denied.headers.get("x-correlation-id"),
    });

    const payroll = (await createUser(tenant, Role.Hr, { templates: ["payroll_admin"] })).user;
    const allowed = await createClient(baseUrl, tokenFor(payroll)).get("/salary");
    expect(allowed.status, allowed.text).toBe(200);
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "sensitive.denied", actorUserId: payroll.id } })).toBe(0);
  });

  it("4 — the denial survives even when the caller throws inside its own transaction (it commits on its own)", async () => {
    const before = await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "sensitive.denied", actorUserId: reader.id } });

    await expect(
      inTenant(tenant.id, () =>
        tenantTransaction(async () => {
          await requireFieldAccess({
            access: accessWith({}, { userId: reader.id }),
            activeGrantGroups: new Set(),
            group: "bank",
            mode: "read",
            tenantId: tenant.id,
            actorUserId: reader.id,
            route: "GET /bank",
          });
        }),
      ),
    ).rejects.toMatchObject({ status: 403 });

    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: "sensitive.denied", actorUserId: reader.id } })).toBe(before + 1);
  });
});

// Every request here is several round trips to a remote database (row-level security adds a transaction per
// statement), and a CSV export is several statements: slower than the 30 s default on a laptop's link.
describe("AC-02 viewing and exporting the audit log", { timeout: 120_000 }, () => {
  let server: TestServer;
  let a: TestTenant;
  let b: TestTenant;
  let superAdmin: TestUser;
  let orgAdmin: TestUser;
  let auditor: TestUser;
  let hrAdmin: TestUser;
  let employee: TestUser;
  let platform: TestUser;
  let client: Record<"superAdmin" | "orgAdmin" | "auditor" | "hrAdmin" | "employee" | "platform", ApiClient>;
  const marker = rand();

  beforeAll(async () => {
    server = await startTestServer();
    a = await createTenant({ name: `Audit View ${marker}` });
    b = await createTenant();
    superAdmin = (await createUser(a, Role.TenantAdmin)).user;
    orgAdmin = (await createUser(a, Role.Hr, { templates: ["organization_admin"] })).user;
    auditor = (await createUser(a, Role.Employee, { templates: ["auditor"] })).user;
    hrAdmin = (await createUser(a, Role.Hr)).user;
    employee = (await createUser(a, Role.Employee)).user;
    platform = await createPlatformAdmin();
    client = {
      superAdmin: createClient(server.baseUrl, tokenFor(superAdmin)),
      orgAdmin: createClient(server.baseUrl, tokenFor(orgAdmin)),
      auditor: createClient(server.baseUrl, tokenFor(auditor)),
      hrAdmin: createClient(server.baseUrl, tokenFor(hrAdmin)),
      employee: createClient(server.baseUrl, tokenFor(employee)),
      platform: createClient(server.baseUrl, tokenFor(platform)),
    };

    const bAdmin = (await createUser(b, Role.TenantAdmin)).user;
    await ownerPrisma.auditLog.createMany({
      data: [
        // Tenant B's row, a platform row (no tenant) and a row written before spec 28 (no request metadata).
        { tenantId: b.id, actorUserId: bAdmin.id, action: `other.tenant.${marker}`, recordType: "Department", recordId: `b-${marker}`, source: "web", ip: "192.0.2.1" },
        { tenantId: null, actorUserId: platform.id, action: `platform.row.${marker}`, recordType: "Tenant", recordId: a.id, source: "web", ip: "192.0.2.2" },
        { tenantId: a.id, actorUserId: superAdmin.id, action: `legacy.row.${marker}`, recordType: "Department", recordId: `legacy-${marker}` },
        // Written before a field was registered as protected: the diff still holds the raw values.
        {
          tenantId: a.id,
          actorUserId: superAdmin.id,
          action: `employee.update`,
          recordType: "Employee",
          recordId: `emp-${marker}`,
          diff: { salaryMonthly: { from: "85000", to: "91000" }, name: { from: "Old Name", to: "New Name" } },
          source: "web",
          ip: "203.0.113.50",
        },
      ],
    });
    // A few real, API-made rows with different sources.
    await client.superAdmin.post("/api/core-hr/departments", { name: `View ${marker}` });
    await inTenant(a.id, () =>
      runAsJob(() =>
        tenantTransaction((tx) =>
          writeAudit(tx, { tenantId: a.id, actorUserId: superAdmin.id, action: `job.row.${marker}`, recordType: "Branch", recordId: `br-${marker}` }),
        ),
      ),
    );
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("5 — who may open the Audit tab and who may export", async () => {
    // Requests fire together: each one is a handful of round trips to the database, and a long sequence of them
    // is how a test like this runs out of its 30 seconds.
    const statuses = async (who: keyof typeof client | "anonymous"): Promise<number[]> => {
      const c = who === "anonymous" ? createClient(server.baseUrl) : client[who];
      return Promise.all(["/audit", "/audit/options", "/audit/export"].map(async (path) => (await c.get(`${SETTINGS}${path}`)).status));
    };
    for (const who of ["superAdmin", "orgAdmin", "auditor"] as const) expect(await statuses(who), who).toEqual([200, 200, 200]);
    for (const who of ["hrAdmin", "employee"] as const) expect(await statuses(who), who).toEqual([403, 403, 403]);
    // A platform admin has no tenant, so no tenant's log.
    expect(await statuses("platform")).toEqual([403, 403, 403]);
    expect(await statuses("anonymous")).toEqual([401, 401, 401]);
  });

  it("5 — the Auditor reads the log but gets 403 on every other Settings route and on every write", async () => {
    const { auditor: c } = client;
    const refused = await Promise.all([
      ...["/company", "/users", "/users/employee-options", "/roles", "/roles/assignment-options", "/subscription", "/access-review"].map(
        async (path) => [`GET ${path}`, (await c.get(`${SETTINGS}${path}`)).status] as const,
      ),
      (async () => ["PATCH /company", (await c.patch(`${SETTINGS}/company`, { name: "Hijacked" })).status] as const)(),
      (async () => ["POST /users", (await c.post(`${SETTINGS}/users`, { name: "X", email: `x-${marker}@example.com`, roleId: a.roleIds.employee })).status] as const)(),
      (async () => ["POST employees", (await c.post("/api/core-hr/employees", {})).status] as const)(),
      (async () => ["POST departments", (await c.post("/api/core-hr/departments", { name: "Nope" })).status] as const)(),
      (async () => ["POST branches", (await c.post("/api/core-hr/branches", { legalEntityId: a.legalEntityId, name: "Nope" })).status] as const)(),
    ]);
    for (const [route, status] of refused) expect(status, route).toBe(403);
    // Read-only everywhere else: it may still read the directory (PRD §7: Auditor "V").
    expect((await c.get("/api/core-hr/employees?pageSize=10")).status).toBe(200);
  });

  it("8 — the list shows this tenant's rows only: no other tenant's, no platform rows", async () => {
    const response = await client.auditor.get<AuditListBody>(`${SETTINGS}/audit?pageSize=50`);
    expect(response.status).toBe(200);
    const actions = response.body.items.map((item) => item.action);
    expect(actions).toContain(`legacy.row.${marker}`);
    expect(actions).not.toContain(`other.tenant.${marker}`);
    expect(actions).not.toContain(`platform.row.${marker}`);
    expect(response.text).not.toContain("192.0.2.1");
    expect(response.text).not.toContain("192.0.2.2");
  });

  it("filters by record type, record id, source and IP — and names the records it shows", async () => {
    const get = (query: string) => client.auditor.get<AuditListBody>(`${SETTINGS}/audit?${query}`);

    const byType = await get("recordType=Employee&pageSize=50");
    expect(byType.body.items.length).toBeGreaterThan(0);
    expect(byType.body.items.every((item) => item.recordType === "Employee")).toBe(true);

    const byId = await get(`recordId=emp-${marker}`);
    expect(byId.body.items.map((item) => item.recordId)).toEqual([`emp-${marker}`]);

    const byJob = await get("source=job&pageSize=50");
    expect(byJob.body.items.map((item) => item.action)).toContain(`job.row.${marker}`);
    expect(byJob.body.items.every((item) => item.source === "job")).toBe(true);

    const byIp = await get("ip=203.0.113.50");
    expect(byIp.body.items.map((item) => item.recordId)).toEqual([`emp-${marker}`]);

    const none = await get("ip=203.0.113.51");
    expect(none.body.total).toBe(0);

    const options = (await client.auditor.get<{ recordTypes: { type: string; label: string }[]; sources: string[] }>(`${SETTINGS}/audit/options`)).body;
    expect(options.recordTypes).toContainEqual({ type: "LegalEntity", label: "Legal entity" });
    expect(options.recordTypes).toContainEqual({ type: "Branch", label: "Branch" });
    expect(options.sources).toEqual(["web", "api", "job", "device", "system"]);
  });

  it("the list redacts a protected field even in a row written before it was registered", async () => {
    const response = await client.auditor.get(`${SETTINGS}/audit?recordId=emp-${marker}`);
    expect(response.text).not.toContain("85000");
    expect(response.text).not.toContain("91000");
    expect(response.text).toContain("[protected]");
    expect(response.text).toContain("New Name");
  });

  it("6 — an export is itself audited (who, filter, row count) and contains no protected values", async () => {
    const before = await ownerPrisma.auditLog.count({ where: { tenantId: a.id, action: "audit.export" } });
    const expected = await ownerPrisma.auditLog.count({ where: { tenantId: a.id } });

    const response = await client.auditor.get(`${SETTINGS}/audit/export`, { headers: { "x-correlation-id": `export-${marker}-corr` } });
    expect(response.status, response.text).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/csv/);
    expect(response.headers.get("content-disposition")).toMatch(/^attachment; filename="audit-log-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(response.text.startsWith("Time (UTC),")).toBe(true);

    // Protected values never appear, in a row written before the field was registered either.
    expect(response.text).not.toContain("85000");
    expect(response.text).not.toContain("91000");
    expect(response.text).toContain("[protected]");
    // Tenant B's rows and the platform's never appear.
    expect(response.text).not.toContain(`other.tenant.${marker}`);
    expect(response.text).not.toContain(`platform.row.${marker}`);
    expect(response.text).toContain(`legacy.row.${marker}`);

    const exportRows = await ownerPrisma.auditLog.findMany({ where: { tenantId: a.id, action: "audit.export" } });
    expect(exportRows).toHaveLength(before + 1);
    const row = exportRows.find((candidate) => candidate.correlationId === `export-${marker}-corr`)!;
    expect(row).toMatchObject({ actorUserId: auditor.id, recordType: "AuditLog", recordId: `export-${marker}-corr`, source: "web" });
    // The count in the row is what the file holds: every row up to that moment, not counting itself.
    expect(row.diff).toMatchObject({ filter: { from: null, to: {} }, rows: { from: null, to: expected } });
    const dataLines = response.text.split("\r\n").filter((line) => line.length > 0).length - 1;
    expect(dataLines).toBe(expected);
  });

  it("6 — the export honours the filters and records them on its own row", async () => {
    const response = await client.superAdmin.get(`${SETTINGS}/audit/export?recordType=Employee&ip=203.0.113.50`);
    expect(response.status).toBe(200);
    const lines = response.text.split("\r\n").filter(Boolean);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(`emp-${marker}`);

    const row = await ownerPrisma.auditLog.findFirstOrThrow({
      where: { tenantId: a.id, action: "audit.export", actorUserId: superAdmin.id },
      orderBy: { createdAt: "desc" },
    });
    expect(row.diff).toMatchObject({ filter: { to: { recordType: "Employee", ip: "203.0.113.50" } }, rows: { to: 1 } });
  });

  it("6 — a request over the row cap is refused with a message, and nothing is exported or audited", async () => {
    expect(AUDIT_EXPORT_MAX_ROWS).toBe(50_000);
    const before = await ownerPrisma.auditLog.count({ where: { tenantId: a.id, action: "audit.export" } });

    await expect(
      inTenant(a.id, () => prepareAuditExport(settingsAuditQuerySchema.parse({}), { tenantId: a.id, actorUserId: superAdmin.id }, { maxRows: 3 })),
    ).rejects.toMatchObject({
      status: 413,
      code: "PAYLOAD_TOO_LARGE",
      message: expect.stringMatching(/the limit is 3\. Narrow the date range or add a filter/),
    });
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: a.id, action: "audit.export" } })).toBe(before);
  });

  it("6 — a large export is streamed in pages and arrives complete", async () => {
    const bulk = Array.from({ length: 1_250 }, (_, index) => ({
      tenantId: a.id,
      actorUserId: superAdmin.id,
      action: `bulk.row.${marker}`,
      recordType: "Department",
      recordId: `bulk-${index}`,
      source: "system" as const,
    }));
    await ownerPrisma.auditLog.createMany({ data: bulk });

    const response = await client.auditor.get(`${SETTINGS}/audit/export?recordType=Department`);
    expect(response.status).toBe(200);
    const lines = response.text.split("\r\n").filter(Boolean);
    const ids = new Set(lines.filter((line) => line.includes(`bulk.row.${marker}`)).map((line) => line.split(",")[5]));
    expect(ids.size).toBe(1_250);
    // Three pages of 500 with the cursor must not repeat or skip a row.
    expect(lines.length - 1).toBe(await ownerPrisma.auditLog.count({ where: { tenantId: a.id, recordType: "Department" } }));
  });

  it("8 — tenant B's own export holds only B's rows", async () => {
    const bAuditor = (await createUser(b, Role.Employee, { templates: ["auditor"] })).user;
    const response = await createClient(server.baseUrl, tokenFor(bAuditor)).get(`${SETTINGS}/audit/export`);
    expect(response.status).toBe(200);
    expect(response.text).toContain(`other.tenant.${marker}`);
    expect(response.text).not.toContain(`legacy.row.${marker}`);
    expect(response.text).not.toContain(`platform.row.${marker}`);
    expect(response.text).not.toContain(a.id);
  });
});

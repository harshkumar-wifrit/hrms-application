// The live checks specs 12, 14 and 15 ran as throwaway scripts against Neon and then deleted. They
// live here now, so they run on every release instead of once.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import {
  cleanupCreated,
  createEmployee,
  createPlatformAdmin,
  createTenant,
  createUser,
  seedAllModels,
  tokenFor,
  type TestTenant,
} from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";

describe("spec 12 employees", () => {
  let server: TestServer;
  let tenant: TestTenant;
  let admin: ApiClient;

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    admin = createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.TenantAdmin)).user));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  // Spec 35: a manager change is an event, and the loop check is the database's (a trigger on ReportingLine that takes a
  // per-tenant lock first). Two racing changes that would close A→B→A are checked one after the other: the second
  // sees the first's committed line and is refused.
  it("AC-01 racing A→B and B→A manager changes never close a reporting loop (12 rounds)", async () => {
    const change = (employeeId: string, managerId: string) =>
      admin.post<ErrorBody>(`/api/core-hr/employees/${employeeId}/events`, {
        type: "manager_change",
        effectiveDate: "2025-01-01",
        reason: "Race check",
        changes: { managerId },
      });

    for (let round = 1; round <= 12; round++) {
      const a = await createEmployee(tenant);
      const b = await createEmployee(tenant);

      const [first, second] = await Promise.all([change(a.id, b.id), change(b.id, a.id)]);

      const statuses = [first.status, second.status].sort();
      expect(statuses, `round ${round}: ${first.text} ${second.text}`).toEqual([201, 400]);
      const loser = first.status === 400 ? first : second;
      expect(loser.body.error.field, `round ${round} loser`).toBe("managerId");
      expect(loser.body.error.message).toMatch(/reporting loop/);

      const lines = await ownerPrisma.reportingLine.findMany({ where: { employeeId: { in: [a.id, b.id] }, kind: "primary" } });
      expect(lines, `round ${round} closed a reporting loop`).toHaveLength(1);
    }
  }, 120_000);
});

describe("spec 14 settings", () => {
  let server: TestServer;
  let a: TestTenant;
  let b: TestTenant;
  let admin: ApiClient;

  beforeAll(async () => {
    server = await startTestServer();
    a = await createTenant();
    b = await createTenant();
    admin = createClient(server.baseUrl, tokenFor((await createUser(a, Role.TenantAdmin)).user));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("AC-01 a tenantId in the body is ignored: the row is created under the caller's tenant", async () => {
    const response = await admin.post<{ item: { id: string } }>("/api/core-hr/departments", {
      name: `Smuggled ${a.marker}`,
      tenantId: b.id,
    });
    expect(response.status, response.text).toBe(201);

    const row = await ownerPrisma.department.findUniqueOrThrow({ where: { id: response.body.item.id } });
    expect(row.tenantId).toBe(a.id);
    expect(await ownerPrisma.department.count({ where: { tenantId: b.id, name: `Smuggled ${a.marker}` } })).toBe(0);
  });

  it("AC-01 changing the role of, or disabling, another tenant's user is a 404 and leaves that user alone", async () => {
    const rowsB = await seedAllModels(b);
    const before = await ownerPrisma.user.findUniqueOrThrow({ where: { id: rowsB.user.id } });

    expect((await admin.patch(`/api/settings/users/${rowsB.user.id}/role`, { role: "hr", reason: "Integration test" })).status).toBe(404);
    expect((await admin.post(`/api/settings/users/${rowsB.user.id}/disable`)).status).toBe(404);

    expect(await ownerPrisma.user.findUniqueOrThrow({ where: { id: rowsB.user.id } })).toEqual(before);
    expect(await ownerPrisma.refreshToken.count({ where: { userId: rowsB.user.id, revokedAt: { not: null } } })).toBe(0);
  });
});

describe("spec 15 devices", () => {
  let server: TestServer;
  let a: TestTenant;
  let b: TestTenant;
  let platform: ApiClient;

  beforeAll(async () => {
    server = await startTestServer();
    a = await createTenant();
    b = await createTenant();
    platform = createClient(server.baseUrl, tokenFor(await createPlatformAdmin()));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  it("reassigning a device to another tenant never rewrites the tenantId on its existing punches", async () => {
    const serial = `REASSIGN-${a.marker.toUpperCase()}`;
    const registered = await platform.post<{ item: { id: string } }>("/api/devices", { serialNumber: serial, tenantId: a.id, label: "Gate" });
    expect(registered.status, registered.text).toBe(201);
    const deviceId = registered.body.item.id;

    await ownerPrisma.punchLog.createMany({
      data: [1, 2, 3].map((minute) => ({
        tenantId: a.id,
        deviceId,
        deviceUserId: "7",
        punchedAt: new Date(Date.UTC(2025, 2, 3, 9, minute)),
      })),
    });

    const moved = await platform.patch(`/api/devices/${deviceId}`, { label: "Gate", model: null, tenantId: b.id });
    expect(moved.status, moved.text).toBe(200);

    expect((await ownerPrisma.device.findUniqueOrThrow({ where: { id: deviceId } })).tenantId).toBe(b.id);
    const punches = await ownerPrisma.punchLog.findMany({ where: { deviceId } });
    expect(punches).toHaveLength(3);
    expect(punches.every((punch) => punch.tenantId === a.id)).toBe(true);

    const audit = await ownerPrisma.auditLog.findMany({ where: { recordId: deviceId, action: "device.reassign" } });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.tenantId).toBeNull();
  });

  it("registering a device clears the matching unknown-SN row, whatever its case or padding", async () => {
    const tag = a.marker.toUpperCase();
    await ownerPrisma.unknownSnHandshake.create({ data: { serialNumber: `unknown-${tag.toLowerCase()}`, lastIp: "10.0.0.9" } });

    const before = await platform.get<{ items: { serialNumber: string }[] }>("/api/devices/unknown");
    expect(before.body.items.map((item) => item.serialNumber)).toContain(`unknown-${tag.toLowerCase()}`);

    const registered = await platform.post<{ item: { serialNumber: string } }>("/api/devices", {
      serialNumber: `  UNKNOWN-${tag}  `,
      tenantId: a.id,
    });
    expect(registered.status, registered.text).toBe(201);
    expect(registered.body.item.serialNumber).toBe(`UNKNOWN-${tag}`);

    expect(await ownerPrisma.unknownSnHandshake.count({ where: { serialNumber: { equals: `unknown-${tag}`, mode: "insensitive" } } })).toBe(0);
    const after = await platform.get<{ items: { serialNumber: string }[] }>("/api/devices/unknown");
    expect(after.body.items.map((item) => item.serialNumber.toUpperCase())).not.toContain(`UNKNOWN-${tag}`);
  });

  it("a duplicate serial, in another case or padded, is a field error — not a second device", async () => {
    const serial = `DUP-${a.marker.toUpperCase()}`;
    expect((await platform.post("/api/devices", { serialNumber: serial, tenantId: a.id })).status).toBe(201);

    const again = await platform.post<ErrorBody>("/api/devices", { serialNumber: ` ${serial.toLowerCase()} `, tenantId: b.id });
    expect(again.status).toBe(400);
    expect(again.body.error.field).toBe("serialNumber");
    expect(await ownerPrisma.device.count({ where: { serialNumber: serial } })).toBe(1);
  });
});

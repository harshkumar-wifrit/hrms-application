import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { listTenantAuditLogs } from "../lib/audit.js";
import { deleteLedgerRows, ownerPrisma } from "../test-support/owner-prisma.js";
import {
  cleanupCreated,
  createPlatformAdmin,
  createTenant,
  createUser,
  tokenFor,
  type TestTenant,
  type TestUser,
} from "../test-support/factories.js";
import { withFailingAudit } from "../test-support/failing-audit.js";
import { createClient, startTestServer, type ApiClient, type TestServer } from "../test-support/http.js";
import { inTenant } from "../test-support/tenant-context.js";

describe("PLT-006 audit atomicity: a change and its audit row commit together or not at all", () => {
  let server: TestServer;
  let tenant: TestTenant;
  let admin: TestUser;
  let adminClient: ApiClient;
  let platformUser: TestUser;
  let platformClient: ApiClient;

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    admin = (await createUser(tenant, Role.TenantAdmin)).user;
    adminClient = createClient(server.baseUrl, tokenFor(admin));
    platformUser = await createPlatformAdmin();
    platformClient = createClient(server.baseUrl, tokenFor(platformUser));
  });

  afterAll(async () => {
    await server?.close();
    await cleanupCreated();
  });

  const departmentsNamed = (name: string) => ownerPrisma.department.count({ where: { tenantId: tenant.id, name } });
  const auditRowsBy = (actorUserId: string, action: string) => ownerPrisma.auditLog.count({ where: { actorUserId, action } });

  for (const injection of ["on-insert", "at-commit"] as const) {
    describe(`failure injected ${injection === "on-insert" ? "in the audit insert" : "at commit, after the audit insert"}`, () => {
      it("department create: neither the department nor its audit row exists", async () => {
        const name = `Atomic ${randomBytes(4).toString("hex")}`;
        // Counted as a delta: the other injection's control run already left one department.create row.
        const auditBefore = await auditRowsBy(admin.id, "department.create");

        await withFailingAudit(admin.id, injection, async () => {
          const response = await adminClient.post("/api/core-hr/departments", { name });
          expect(response.status, response.text).toBe(500);
        });

        expect(await departmentsNamed(name)).toBe(0);
        expect(await auditRowsBy(admin.id, "department.create")).toBe(auditBefore);

        // Control: with the trigger gone the same request succeeds, so the zero above means "rolled back".
        const retry = await adminClient.post("/api/core-hr/departments", { name });
        expect(retry.status, retry.text).toBe(201);
        expect(await departmentsNamed(name)).toBe(1);
        expect(await auditRowsBy(admin.id, "department.create")).toBe(auditBefore + 1);
      });

      it("legal entity, branch and cost centre (spec 24): a failed audit row leaves no change behind", async () => {
        const suffix = randomBytes(4).toString("hex");
        const entityName = `Atomic Entity ${suffix}`;
        const branchName = `Atomic Branch ${suffix}`;
        const costCode = `AT-${suffix}`;
        const keep = await ownerPrisma.legalEntity.create({ data: { tenantId: tenant.id, name: `Keep ${suffix}` } });
        const keepBranch = await ownerPrisma.branch.create({
          data: { tenantId: tenant.id, legalEntityId: tenant.legalEntityId, name: `Keep branch ${suffix}` },
        });
        const auditCount = () => ownerPrisma.auditLog.count({ where: { actorUserId: admin.id, action: { in: ["legal_entity.create", "legal_entity.deactivate", "branch.create", "branch.update", "cost_centre.create"] } } });
        const auditBefore = await auditCount();

        await withFailingAudit(admin.id, injection, async () => {
          const responses = [
            await adminClient.post("/api/core-hr/legal-entities", { name: entityName, fiscalYearStartMonth: 4 }),
            await adminClient.post("/api/core-hr/branches", { legalEntityId: tenant.legalEntityId, name: branchName }),
            await adminClient.post("/api/core-hr/cost-centres", { code: costCode, name: "Atomic" }),
            await adminClient.patch(`/api/core-hr/branches/${keepBranch.id}`, { name: `Renamed ${suffix}` }),
            await adminClient.post(`/api/core-hr/legal-entities/${keep.id}/deactivate`),
          ];
          for (const response of responses) expect(response.status, response.text).toBe(500);
        });

        expect(await ownerPrisma.legalEntity.count({ where: { tenantId: tenant.id, name: entityName } })).toBe(0);
        expect(await ownerPrisma.branch.count({ where: { tenantId: tenant.id, name: branchName } })).toBe(0);
        expect(await ownerPrisma.costCentre.count({ where: { tenantId: tenant.id, code: costCode } })).toBe(0);
        expect((await ownerPrisma.branch.findUniqueOrThrow({ where: { id: keepBranch.id } })).name).toBe(`Keep branch ${suffix}`);
        expect((await ownerPrisma.legalEntity.findUniqueOrThrow({ where: { id: keep.id } })).status).toBe("active");
        expect(await auditCount()).toBe(auditBefore);

        // Control: with the trigger gone the same requests succeed, so the zeros above mean "rolled back".
        expect((await adminClient.post("/api/core-hr/legal-entities", { name: entityName, fiscalYearStartMonth: 4 })).status).toBe(201);
        expect((await adminClient.post(`/api/core-hr/legal-entities/${keep.id}/deactivate`)).status).toBe(200);
        expect(await auditCount()).toBe(auditBefore + 2);
      });

      it("tenant-module toggle: the module keeps its status and no audit row exists", async () => {
        const where = { tenantId_moduleCode: { tenantId: tenant.id, moduleCode: "reports" as const } };
        const before = await ownerPrisma.tenantModule.findUniqueOrThrow({ where });
        expect(before.status).toBe("active");

        await withFailingAudit(platformUser.id, injection, async () => {
          const response = await platformClient.patch(`/api/tenants/${tenant.id}/modules/reports/toggle`, { enabled: false });
          expect(response.status, response.text).toBe(500);
        });

        expect((await ownerPrisma.tenantModule.findUniqueOrThrow({ where })).status).toBe("active");
        expect(await auditRowsBy(platformUser.id, "tenant_module.toggle")).toBe(0);

        // Control, then restore for the next iteration.
        expect((await platformClient.patch(`/api/tenants/${tenant.id}/modules/reports/toggle`, { enabled: false })).status).toBe(200);
        expect((await ownerPrisma.tenantModule.findUniqueOrThrow({ where })).status).toBe("suspended");
        expect(await auditRowsBy(platformUser.id, "tenant_module.toggle")).toBe(1);
        expect((await platformClient.patch(`/api/tenants/${tenant.id}/modules/reports/toggle`, { enabled: true })).status).toBe(200);
        await deleteLedgerRows("AuditLog", (tx) => tx.auditLog.deleteMany({ where: { actorUserId: platformUser.id, action: "tenant_module.toggle" } }));
      });
    });
  }
});

describe("AC-01 the tenant audit reader never crosses tenants", () => {
  let a: TestTenant;
  let b: TestTenant;
  let actorA: string;
  let actorB: string;
  const sharedRecordId = `rec-${randomBytes(4).toString("hex")}`;

  beforeAll(async () => {
    a = await createTenant();
    b = await createTenant();
    actorA = (await createUser(a, Role.TenantAdmin)).user.id;
    actorB = (await createUser(b, Role.TenantAdmin)).user.id;
    const platformActor = (await createPlatformAdmin()).id;

    // The same recordId under three owners: tenant A, tenant B, and the platform (tenantId null).
    await ownerPrisma.auditLog.createMany({
      data: [
        { tenantId: a.id, actorUserId: actorA, action: "seed.a", recordType: "Employee", recordId: sharedRecordId },
        { tenantId: b.id, actorUserId: actorB, action: "seed.b", recordType: "Employee", recordId: sharedRecordId },
        { tenantId: null, actorUserId: platformActor, action: "seed.platform", recordType: "Employee", recordId: sharedRecordId },
      ],
    });
  });

  afterAll(cleanupCreated);

  it("filtering by a recordId that also exists under tenant B and the platform returns only A's row", async () => {
    const result = await inTenant(a.id, () => listTenantAuditLogs({ recordId: sharedRecordId }));
    expect(result.items.map((row) => row.action)).toEqual(["seed.a"]);
    expect(result.total).toBe(1);
  });

  it("no filter: every row is A's, none is B's or the platform's", async () => {
    const result = await inTenant(a.id, () => listTenantAuditLogs({ pageSize: 100 }));
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.every((row) => row.tenantId === a.id)).toBe(true);
  });

  it("filtering by B's actor, or by a platform action, finds nothing", async () => {
    expect((await inTenant(a.id, () => listTenantAuditLogs({ actorUserId: actorB }))).total).toBe(0);
    expect((await inTenant(a.id, () => listTenantAuditLogs({ action: "seed.platform" }))).total).toBe(0);
    expect((await inTenant(a.id, () => listTenantAuditLogs({ action: "seed.b" }))).total).toBe(0);
  });

  it("B sees B's row only", async () => {
    const result = await inTenant(b.id, () => listTenantAuditLogs({ recordId: sharedRecordId }));
    expect(result.items.map((row) => row.action)).toEqual(["seed.b"]);
  });

  it("throws without a tenant context", async () => {
    await expect(listTenantAuditLogs({ recordId: sharedRecordId })).rejects.toThrow(/without tenant context/);
  });
});

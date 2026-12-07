// Spec 24 — legal entities, branches, cost centres (PLT-001, HRO-001), against real Postgres. The
// cross-tenant and RLS sides are covered by the generated sweeps (isolation / rls / tenant-scope); this file is
// the behaviour: uniqueness, the branch↔entity rule, deactivation, audit rows, roles and the deactivate/assign race.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import {
  cleanupCreated,
  createPlatformAdmin,
  createTenant,
  createUser,
  deleteTenants,
  tokenFor,
  type TestTenant,
} from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { employeeBody } from "../test-support/route-cases.js";

const CORE_HR = "/api/core-hr";
const rand = (): string => randomBytes(4).toString("hex");

type EntityItem = { id: string; name: string; legalName: string | null; fiscalYearStartMonth: number; status: string; employeeCount: number };
type BranchItem = { id: string; name: string; code: string | null; status: string; legalEntity: { id: string; name: string }; employeeCount: number };
type CostCentreItem = { id: string; code: string; name: string; status: string; employeeCount: number };
type EmployeeItem = {
  id: string;
  code: string;
  legalEntity: { id: string; name: string };
  branch: { id: string; name: string } | null;
  costCentre: { id: string; code: string; name: string } | null;
};

describe("PLT-001 / HRO-001 organization structure", () => {
  let server: TestServer;
  let tenant: TestTenant;
  let admin: ApiClient;
  let hr: ApiClient;
  let manager: ApiClient;
  let employee: ApiClient;
  let adminUserId: string;
  const extraTenantIds: string[] = [];

  beforeAll(async () => {
    server = await startTestServer();
    tenant = await createTenant();
    const adminUser = (await createUser(tenant, Role.TenantAdmin)).user;
    adminUserId = adminUser.id;
    admin = createClient(server.baseUrl, tokenFor(adminUser));
    hr = createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.Hr)).user));
    manager = createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.Manager)).user));
    employee = createClient(server.baseUrl, tokenFor((await createUser(tenant, Role.Employee)).user));
  });

  afterAll(async () => {
    await server?.close();
    await deleteTenants(extraTenantIds);
    await cleanupCreated();
  });

  const createEntity = async (overrides: Record<string, unknown> = {}): Promise<EntityItem> => {
    const response = await admin.post<{ item: EntityItem }>(`${CORE_HR}/legal-entities`, {
      name: `Entity ${rand()}`,
      fiscalYearStartMonth: 4,
      ...overrides,
    });
    expect(response.status, response.text).toBe(201);
    return response.body.item;
  };

  const createBranch = async (legalEntityId: string, overrides: Record<string, unknown> = {}): Promise<BranchItem> => {
    const response = await admin.post<{ item: BranchItem }>(`${CORE_HR}/branches`, {
      legalEntityId,
      name: `Branch ${rand()}`,
      ...overrides,
    });
    expect(response.status, response.text).toBe(201);
    return response.body.item;
  };

  const createCostCentre = async (overrides: Record<string, unknown> = {}): Promise<CostCentreItem> => {
    const response = await admin.post<{ item: CostCentreItem }>(`${CORE_HR}/cost-centres`, {
      code: `CC-${rand()}`,
      name: "Operations",
      ...overrides,
    });
    expect(response.status, response.text).toBe(201);
    return response.body.item;
  };

  const hire = (legalEntityId: string, overrides: Record<string, unknown> = {}) =>
    admin.post<{ item: EmployeeItem } & Partial<ErrorBody>>(
      `${CORE_HR}/employees`,
      employeeBody({ code: `N-${rand()}`, name: "New Hire", email: null, legalEntityId }, overrides),
    );

  const auditRows = (recordId: string) =>
    ownerPrisma.auditLog.findMany({ where: { recordId }, orderBy: { createdAt: "asc" } });

  // ── PLT-001: tenant creation ───────────────────────────────────────────────────────────────────
  // Decision OWN-1 changed the second half: the first admin is the organization OWNER, a login with no employee record, so
  // the tenant starts with its legal entity and no employees (it used to create an ADMIN-0001 employee in that entity).
  it("PLT-001 a new tenant starts with one legal entity named after it, and its first admin is the owner, not an employee", async () => {
    const platform = createClient(server.baseUrl, tokenFor(await createPlatformAdmin()));
    const slug = `org-${rand()}`;
    const response = await platform.post<{ tenant: { id: string; name: string } }>("/api/tenants", {
      name: `Fresh Company ${slug}`,
      slug,
      timezone: "Asia/Kolkata",
      adminName: "First Admin",
      adminEmail: `admin-${slug}@org.test.example`,
      modules: [{ moduleCode: "core_hr", startsAt: "2026-01-01", endsAt: "2027-01-01" }],
    });
    expect(response.status, response.text).toBe(201);
    const tenantId = response.body.tenant.id;
    extraTenantIds.push(tenantId);

    const entities = await ownerPrisma.legalEntity.findMany({ where: { tenantId } });
    expect(entities).toHaveLength(1);
    expect(entities[0]).toMatchObject({ name: `Fresh Company ${slug}`, fiscalYearStartMonth: 4, status: "active" });
    expect(await ownerPrisma.employee.count({ where: { tenantId } })).toBe(0);
    const tenant = await ownerPrisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { ownerUserId: true } });
    expect(await ownerPrisma.user.findUniqueOrThrow({ where: { id: tenant.ownerUserId! } })).toMatchObject({ tenantId, name: "First Admin", employeeId: null });
  });

  // ── create, duplicates ─────────────────────────────────────────────────────────────────────────
  describe("create and uniqueness", () => {
    it("creates an entity, a branch under it and a cost centre, each visible in its list", async () => {
      const entity = await createEntity({ name: "  Zed Exports  ", legalName: "Zed Exports LLP", fiscalYearStartMonth: 1 });
      expect(entity).toMatchObject({ name: "Zed Exports", legalName: "Zed Exports LLP", fiscalYearStartMonth: 1, status: "active", employeeCount: 0 });

      const branch = await createBranch(entity.id, { name: "Head Office", code: "HO", address: "Surat" });
      expect(branch).toMatchObject({ name: "Head Office", code: "HO", legalEntity: { id: entity.id, name: "Zed Exports" } });

      const centre = await createCostCentre({ code: "OPS", name: "Operations" });
      expect(centre).toMatchObject({ code: "OPS", status: "active" });

      const entities = (await admin.get<{ items: EntityItem[] }>(`${CORE_HR}/legal-entities`)).body.items;
      expect(entities.map((item) => item.id)).toEqual(expect.arrayContaining([entity.id, tenant.legalEntityId]));
      expect((await admin.get<{ items: BranchItem[] }>(`${CORE_HR}/branches`)).body.items.map((item) => item.id)).toContain(branch.id);
      expect((await admin.get<{ items: CostCentreItem[] }>(`${CORE_HR}/cost-centres`)).body.items.map((item) => item.id)).toContain(centre.id);
    });

    it("rejects a duplicate entity name case-insensitively, as a field error", async () => {
      const entity = await createEntity({ name: `Dup Entity ${rand()}` });
      for (const name of [entity.name.toUpperCase(), `  ${entity.name.toLowerCase()}  `]) {
        const response = await admin.post<ErrorBody>(`${CORE_HR}/legal-entities`, { name, fiscalYearStartMonth: 4 });
        expect(response.status, name).toBe(400);
        expect(response.body.error).toMatchObject({ code: "VALIDATION_ERROR", field: "name" });
      }
      // Renaming another entity onto it is a duplicate too.
      const other = await createEntity();
      const rename = await admin.patch<ErrorBody>(`${CORE_HR}/legal-entities/${other.id}`, { name: entity.name.toLowerCase(), fiscalYearStartMonth: 4 });
      expect(rename.status).toBe(400);
      expect(rename.body.error.field).toBe("name");
    });

    it("keeps branch names unique per legal entity, not per company", async () => {
      const first = await createEntity();
      const second = await createEntity();
      const name = `Plant ${rand()}`;
      await createBranch(first.id, { name });

      const duplicate = await admin.post<ErrorBody>(`${CORE_HR}/branches`, { legalEntityId: first.id, name: name.toUpperCase() });
      expect(duplicate.status).toBe(400);
      expect(duplicate.body.error.field).toBe("name");

      await createBranch(second.id, { name }); // same name under another entity is fine
    });

    it("identifies a cost centre by its code: a duplicate code is refused case-insensitively, a repeated name is not", async () => {
      const code = `DUP-${rand()}`;
      await createCostCentre({ code, name: "Shared name" });

      const duplicate = await admin.post<ErrorBody>(`${CORE_HR}/cost-centres`, { code: code.toLowerCase(), name: "Other" });
      expect(duplicate.status).toBe(400);
      expect(duplicate.body.error.field).toBe("code");

      await createCostCentre({ name: "Shared name" });
    });

    it("validates input: empty, over-long and out-of-range values are 400 on the right field", async () => {
      const post = (path: string, body: unknown) => admin.post<ErrorBody>(`${CORE_HR}/${path}`, body);
      expect((await post("legal-entities", { name: "", fiscalYearStartMonth: 4 })).body.error.field).toBe("name");
      expect((await post("legal-entities", { name: "x".repeat(101), fiscalYearStartMonth: 4 })).status).toBe(400);
      for (const month of [0, 13, 4.5, "April"]) {
        const response = await post("legal-entities", { name: `Month ${rand()}`, fiscalYearStartMonth: month });
        expect(response.status, String(month)).toBe(400);
        expect(response.body.error.field).toBe("fiscalYearStartMonth");
      }
      expect((await post("branches", { name: "No entity" })).body.error.field).toBe("legalEntityId");
      expect((await post("cost-centres", { code: "", name: "No code" })).body.error.field).toBe("code");
    });

    it("never moves a branch to another legal entity, even if the body asks", async () => {
      const home = await createEntity();
      const elsewhere = await createEntity();
      const branch = await createBranch(home.id);

      const response = await admin.patch<{ item: BranchItem }>(`${CORE_HR}/branches/${branch.id}`, {
        name: `Renamed ${rand()}`,
        legalEntityId: elsewhere.id,
      });
      expect(response.status, response.text).toBe(200);
      expect(response.body.item.legalEntity.id).toBe(home.id);
      expect((await ownerPrisma.branch.findUniqueOrThrow({ where: { id: branch.id } })).legalEntityId).toBe(home.id);
    });

    it("refuses a branch under an inactive legal entity", async () => {
      const entity = await createEntity();
      expect((await admin.post(`${CORE_HR}/legal-entities/${entity.id}/deactivate`)).status).toBe(200);

      const response = await admin.post<ErrorBody>(`${CORE_HR}/branches`, { legalEntityId: entity.id, name: "Late" });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatchObject({ field: "legalEntityId", message: "That legal entity is inactive" });
    });
  });

  // ── employees ──────────────────────────────────────────────────────────────────────────────────
  describe("employees", () => {
    it("an employee with a branch from a different legal entity is a 400 on branchId, and nothing is created", async () => {
      const entity = await createEntity();
      const foreignBranch = await createBranch(entity.id);
      const before = await ownerPrisma.employee.count({ where: { tenantId: tenant.id } });

      const response = await hire(tenant.legalEntityId, { branchId: foreignBranch.id });

      expect(response.status, response.text).toBe(400);
      expect(response.body.error).toMatchObject({ code: "VALIDATION_ERROR", field: "branchId" });
      expect(await ownerPrisma.employee.count({ where: { tenantId: tenant.id } })).toBe(before);
    });

    it("saves and returns the entity, branch and cost centre, and the employee's audit trail names them", async () => {
      const entity = await createEntity({ name: `Audit Entity ${rand()}` });
      const branch = await createBranch(entity.id, { name: `Audit Branch ${rand()}` });
      const centre = await createCostCentre({ code: `AUD-${rand()}`, name: "Audit CC" });

      const created = await hire(entity.id, { branchId: branch.id, costCentreId: centre.id });
      expect(created.status, created.text).toBe(201);
      expect(created.body.item).toMatchObject({
        legalEntity: { id: entity.id, name: entity.name },
        branch: { id: branch.id, name: branch.name },
        costCentre: { id: centre.id, code: centre.code, name: "Audit CC" },
      });

      const detail = await admin.get<{ item: EmployeeItem }>(`${CORE_HR}/employees/${created.body.item.id}`);
      expect(detail.body.item.legalEntity.id).toBe(entity.id);
      expect(detail.body.item.branch?.id).toBe(branch.id);

      const audit = await admin.get<{ items: { changes: { label: string; to: string | null }[] }[] }>(
        `${CORE_HR}/employees/${created.body.item.id}/audit`,
      );
      const changes = audit.body.items.flatMap((entry) => entry.changes);
      expect(changes).toEqual(
        expect.arrayContaining([
          { label: "Legal entity", from: null, to: entity.name },
          { label: "Branch", from: null, to: branch.name },
          { label: "Cost centre", from: null, to: `${centre.code} · Audit CC` },
        ]),
      );
    });

    it("lists employees filtered by legal entity and by branch", async () => {
      const entity = await createEntity();
      const branch = await createBranch(entity.id);
      const other = await createBranch(entity.id);
      const inBranch = (await hire(entity.id, { branchId: branch.id })).body.item;
      const inEntity = (await hire(entity.id, { branchId: other.id })).body.item;

      const byEntity = await admin.get<{ items: EmployeeItem[]; total: number }>(
        `${CORE_HR}/employees?legalEntityId=${entity.id}&status=all&pageSize=100`,
      );
      expect(byEntity.body.items.map((item) => item.id).sort()).toEqual([inBranch.id, inEntity.id].sort());

      const byBranch = await admin.get<{ items: EmployeeItem[] }>(`${CORE_HR}/employees?branchId=${branch.id}&status=all&pageSize=100`);
      expect(byBranch.body.items.map((item) => item.id)).toEqual([inBranch.id]);

      const none = await admin.get<{ items: EmployeeItem[] }>(
        `${CORE_HR}/employees?legalEntityId=${tenant.legalEntityId}&branchId=${branch.id}&status=all`,
      );
      expect(none.body.items).toEqual([]);
    });

    it("rejects inactive or unknown units on assignment, but leaves an employee already on one editable", async () => {
      const entity = await createEntity();
      const branch = await createBranch(entity.id);
      const centre = await createCostCentre();
      const created = (await hire(entity.id, { branchId: branch.id, costCentreId: centre.id })).body.item;

      // Deactivating is refused while the employee is active — exit them, then deactivate everything.
      expect((await admin.post(`${CORE_HR}/legal-entities/${entity.id}/deactivate`)).status).toBe(409);
      const asBody = (overrides: Record<string, unknown>) =>
        employeeBody({ code: created.code, name: "New Hire", email: null, legalEntityId: entity.id }, {
          branchId: branch.id,
          costCentreId: centre.id,
          ...overrides,
        });
      // An exit is an employment event (spec 35); dated in the past, it applies at once.
      const exited = await admin.post(`${CORE_HR}/employees/${created.id}/events`, {
        type: "exit",
        effectiveDate: "2025-06-30",
        reason: "Resigned",
      });
      expect(exited.status, exited.text).toBe(201);
      for (const path of [`legal-entities/${entity.id}`, `branches/${branch.id}`, `cost-centres/${centre.id}`]) {
        expect((await admin.post(`${CORE_HR}/${path}/deactivate`)).status, path).toBe(200);
      }

      // The exited employee still sits on the inactive units and can be renamed without moving.
      const rename = await admin.patch(`${CORE_HR}/employees/${created.id}`, asBody({ status: "exited", name: "Renamed Hire" }));
      expect(rename.status, rename.text).toBe(200);

      // New assignments to inactive units are refused, field by field.
      const toEntity = await hire(entity.id);
      expect(toEntity.body.error).toMatchObject({ field: "legalEntityId", message: "That legal entity is inactive" });
      const idleBranch = await createBranch(tenant.legalEntityId);
      expect((await admin.post(`${CORE_HR}/branches/${idleBranch.id}/deactivate`)).status).toBe(200);
      const toBranch = await hire(tenant.legalEntityId, { branchId: idleBranch.id });
      expect(toBranch.body.error).toMatchObject({ field: "branchId", message: "That branch is inactive" });
      const toCentre = await hire(tenant.legalEntityId, { costCentreId: centre.id });
      expect(toCentre.body.error).toMatchObject({ field: "costCentreId", message: "That cost centre is inactive" });
      const unknown = await hire("no-such-entity");
      expect(unknown.body.error?.field).toBe("legalEntityId");
    });

    it("moving an employee to another entity (a transfer, spec 35) requires clearing the old entity's branch", async () => {
      const from = await createEntity();
      const to = await createEntity();
      const branch = await createBranch(from.id);
      const created = (await hire(from.id, { branchId: branch.id })).body.item;
      const transfer = (changes: Record<string, unknown>) =>
        admin.post<ErrorBody>(`${CORE_HR}/employees/${created.id}/events`, {
          type: "transfer",
          effectiveDate: "2025-06-01",
          reason: "Moved to the new company",
          changes: { legalEntityId: to.id, ...changes },
        });

      const keepsBranch = await transfer({});
      expect(keepsBranch.status).toBe(400);
      expect(keepsBranch.body.error.field).toBe("branchId");

      const clears = await transfer({ branchId: null });
      expect(clears.status, clears.text).toBe(201);
      const after = await admin.get<{ item: EmployeeItem }>(`${CORE_HR}/employees/${created.id}`);
      expect(after.body.item).toMatchObject({ legalEntity: { id: to.id }, branch: null });
    });
  });

  // ── deactivation ───────────────────────────────────────────────────────────────────────────────
  describe("deactivation", () => {
    it("an entity with active employees is a 409 naming the count; with none it is a 200; exited employees do not block", async () => {
      const entity = await createEntity();
      await hire(entity.id);
      await hire(entity.id);

      const refused = await admin.post<ErrorBody>(`${CORE_HR}/legal-entities/${entity.id}/deactivate`);
      expect(refused.status).toBe(409);
      expect(refused.body.error).toMatchObject({ code: "CONFLICT", message: expect.stringContaining("2 active employees") });
      expect((await ownerPrisma.legalEntity.findUniqueOrThrow({ where: { id: entity.id } })).status).toBe("active");

      // Exit both: the count drops to zero and the deactivation goes through.
      await ownerPrisma.employee.updateMany({ where: { legalEntityId: entity.id }, data: { status: "exited" } });
      const done = await admin.post<{ item: EntityItem }>(`${CORE_HR}/legal-entities/${entity.id}/deactivate`);
      expect(done.status, done.text).toBe(200);
      expect(done.body.item).toMatchObject({ status: "inactive", employeeCount: 0 });
      // The exited employees keep their assignment — nothing is deleted or moved.
      expect(await ownerPrisma.employee.count({ where: { legalEntityId: entity.id } })).toBe(2);
    });

    it("branches and cost centres are protected the same way, and reactivating restores them", async () => {
      const branch = await createBranch(tenant.legalEntityId);
      const centre = await createCostCentre();
      const created = (await hire(tenant.legalEntityId, { branchId: branch.id, costCentreId: centre.id })).body.item;

      expect((await admin.post<ErrorBody>(`${CORE_HR}/branches/${branch.id}/deactivate`)).body.error.message).toContain("1 active employee");
      expect((await admin.post<ErrorBody>(`${CORE_HR}/cost-centres/${centre.id}/deactivate`)).body.error.message).toContain("1 active employee");

      await ownerPrisma.employee.update({ where: { id: created.id }, data: { status: "exited" } });
      expect((await admin.post(`${CORE_HR}/branches/${branch.id}/deactivate`)).status).toBe(200);
      expect((await admin.post(`${CORE_HR}/cost-centres/${centre.id}/deactivate`)).status).toBe(200);
      expect((await ownerPrisma.branch.findUniqueOrThrow({ where: { id: branch.id } })).status).toBe("inactive");

      expect((await admin.post(`${CORE_HR}/branches/${branch.id}/reactivate`)).status).toBe(200);
      expect((await admin.post(`${CORE_HR}/cost-centres/${centre.id}/reactivate`)).status).toBe(200);
      expect((await ownerPrisma.costCentre.findUniqueOrThrow({ where: { id: centre.id } })).status).toBe("active");
    });

    it("the units are never deleted: there is no DELETE route, and neither runtime role holds DELETE on the tables", async () => {
      const entity = await createEntity();
      for (const path of [`legal-entities/${entity.id}`, `branches/${entity.id}`, `cost-centres/${entity.id}`]) {
        expect((await admin.delete(`${CORE_HR}/${path}`)).status, path).toBe(404);
      }

      const grants = await ownerPrisma.$queryRaw<{ role: string; tbl: string; can_delete: boolean }[]>`
        SELECT r.role, t.tbl, has_table_privilege(r.role, format('public.%I', t.tbl), 'DELETE') AS can_delete
        FROM (VALUES ('hrms_app'), ('hrms_platform')) AS r(role)
        CROSS JOIN (VALUES ('LegalEntity'), ('Branch'), ('CostCentre')) AS t(tbl)`;
      expect(grants).toHaveLength(6);
      expect(grants.filter((grant) => grant.can_delete)).toEqual([]);
    });

    it("racing a deactivation against an assignment never leaves an active employee on an inactive entity", async () => {
      const outcomes = { deactivated: 0, assigned: 0 };
      for (let round = 0; round < 8; round += 1) {
        const entity = await createEntity();
        const [deactivate, assign] = await Promise.all([
          admin.post<ErrorBody>(`${CORE_HR}/legal-entities/${entity.id}/deactivate`),
          hire(entity.id),
        ]);

        const stored = await ownerPrisma.legalEntity.findUniqueOrThrow({ where: { id: entity.id } });
        const active = await ownerPrisma.employee.count({ where: { legalEntityId: entity.id, status: "active" } });
        // Either the deactivation won (200) and the hire was refused, or the hire won (201) and the deactivation was a 409.
        if (deactivate.status === 200) {
          expect(assign.status, `round ${round}: ${assign.text}`).toBe(400);
          expect(stored.status).toBe("inactive");
          outcomes.deactivated += 1;
        } else {
          expect(deactivate.status, `round ${round}: ${deactivate.text}`).toBe(409);
          expect(assign.status, `round ${round}: ${assign.text}`).toBe(201);
          expect(stored.status).toBe("active");
          outcomes.assigned += 1;
        }
        expect(stored.status === "inactive" && active > 0, `round ${round}: active employee on an inactive entity`).toBe(false);
      }
      expect(outcomes.deactivated + outcomes.assigned).toBe(8);
    });
  });

  // ── audit ──────────────────────────────────────────────────────────────────────────────────────
  describe("audit", () => {
    it("each mutation writes exactly one audit row with changed fields only; a no-op writes none", async () => {
      const entity = await createEntity({ name: `Audited ${rand()}`, fiscalYearStartMonth: 4 });
      expect((await auditRows(entity.id)).map((row) => row.action)).toEqual(["legal_entity.create"]);

      const edit = await admin.patch(`${CORE_HR}/legal-entities/${entity.id}`, { name: entity.name, fiscalYearStartMonth: 1 });
      expect(edit.status).toBe(200);
      let rows = await auditRows(entity.id);
      expect(rows.map((row) => row.action)).toEqual(["legal_entity.create", "legal_entity.update"]);
      expect(rows[1]!.diff).toEqual({ fiscalYearStartMonth: { from: 4, to: 1 } });
      expect(rows[1]).toMatchObject({ tenantId: tenant.id, actorUserId: adminUserId, recordType: "LegalEntity" });

      // Same body again: nothing changed, so nothing is written.
      expect((await admin.patch(`${CORE_HR}/legal-entities/${entity.id}`, { name: entity.name, fiscalYearStartMonth: 1 })).status).toBe(200);
      expect(await auditRows(entity.id)).toHaveLength(2);

      expect((await admin.post(`${CORE_HR}/legal-entities/${entity.id}/deactivate`)).status).toBe(200);
      expect((await admin.post(`${CORE_HR}/legal-entities/${entity.id}/deactivate`)).status).toBe(200); // already inactive: no-op
      expect((await admin.post(`${CORE_HR}/legal-entities/${entity.id}/reactivate`)).status).toBe(200);
      rows = await auditRows(entity.id);
      expect(rows.map((row) => row.action)).toEqual([
        "legal_entity.create",
        "legal_entity.update",
        "legal_entity.deactivate",
        "legal_entity.reactivate",
      ]);
      expect(rows[2]!.diff).toEqual({ status: { from: "active", to: "inactive" } });
    });

    it("branches and cost centres audit under branch.* and cost_centre.*", async () => {
      const branch = await createBranch(tenant.legalEntityId);
      await admin.patch(`${CORE_HR}/branches/${branch.id}`, { name: `${branch.name} II` });
      const centre = await createCostCentre();
      await admin.patch(`${CORE_HR}/cost-centres/${centre.id}`, { code: centre.code, name: "Renamed" });
      await admin.post(`${CORE_HR}/cost-centres/${centre.id}/deactivate`);

      expect((await auditRows(branch.id)).map((row) => row.action)).toEqual(["branch.create", "branch.update"]);
      expect((await auditRows(centre.id)).map((row) => row.action)).toEqual([
        "cost_centre.create",
        "cost_centre.update",
        "cost_centre.deactivate",
      ]);
    });

    it("the Settings audit log reads these rows by name", async () => {
      const entity = await createEntity({ name: `Readable ${rand()}` });
      const response = await admin.get<{ items: { record: string; action: string }[] }>(`/api/settings/audit?pageSize=100`);
      expect(response.body.items.find((item) => item.action === "legal_entity.create" && item.record === `Legal entity · ${entity.name}`)).toBeDefined();
    });
  });

  // ── roles ──────────────────────────────────────────────────────────────────────────────────────
  describe("org:manage", () => {
    const routes = (): [string, string][] =>
      ["legal-entities", "branches", "cost-centres"].flatMap((kind): [string, string][] => [
        ["GET", `${CORE_HR}/${kind}`],
        ["POST", `${CORE_HR}/${kind}`],
        ["PATCH", `${CORE_HR}/${kind}/some-id`],
        ["POST", `${CORE_HR}/${kind}/some-id/deactivate`],
        ["POST", `${CORE_HR}/${kind}/some-id/reactivate`],
      ]);

    it("tenant_admin and hr manage all three", async () => {
      for (const client of [admin, hr]) {
        for (const kind of ["legal-entities", "branches", "cost-centres"]) {
          expect((await client.get(`${CORE_HR}/${kind}`)).status, kind).toBe(200);
        }
      }
      const created = await hr.post(`${CORE_HR}/cost-centres`, { code: `HR-${rand()}`, name: "Created by HR" });
      expect(created.status, created.text).toBe(201);
    });

    it("manager and employee get 403 on every route, before anything is looked up", async () => {
      for (const [label, client] of [["manager", manager], ["employee", employee]] as const) {
        for (const [method, path] of routes()) {
          const response = await client.request<ErrorBody>(method, path, { body: method === "GET" ? undefined : {} });
          expect(response.status, `${label} ${method} ${path}`).toBe(403);
        }
      }
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, tenantPrismaMock, writeAuditMock } = vi.hoisted(() => {
  const delegate = () => ({
    findMany: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    count: vi.fn(),
  });
  const tx = {
    legalEntity: delegate(),
    branch: delegate(),
    costCentre: delegate(),
    employee: delegate(),
    // Spec 78 (decision 78-11): deactivation takes the role-administration lock and ends Allows targeted at the place.
    userPermissionOverride: { findMany: vi.fn(async () => [] as { userId: string }[]) },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(async () => 0),
  };
  return {
    tx,
    tenantPrismaMock: {
      ...tx,
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown, _options?: unknown) => callback(tx)),
    },
    writeAuditMock: vi.fn(),
  };
});

vi.mock("../../lib/tenant-scope.js", () => ({
  tenantPrisma: tenantPrismaMock,
  tenantTransaction: (callback: (client: unknown) => unknown, options?: unknown) => tenantPrismaMock.$transaction(callback, options),
}));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));

import { Prisma } from "../../generated/prisma/client.js";
import {
  createBranch,
  createCostCentre,
  createLegalEntity,
  diffBranch,
  diffCostCentre,
  diffLegalEntity,
  listBranches,
  listCostCentres,
  listLegalEntities,
  lockOrgUnit,
  setBranchStatus,
  setCostCentreStatus,
  setLegalEntityStatus,
  updateBranch,
  updateCostCentre,
  updateLegalEntity,
} from "./org-structure-service.js";

const ctx = { tenantId: "t1", actorUserId: "u1" };

const prismaError = (code: string) => new Prisma.PrismaClientKnownRequestError("boom", { code, clientVersion: "test" });

const entityRow = (overrides: Record<string, unknown> = {}) => ({
  id: "le1",
  name: "Acme Textiles",
  legalName: "Acme Textiles Pvt Ltd",
  fiscalYearStartMonth: 4,
  status: "active",
  _count: { employees: 0 },
  ...overrides,
});

const branchRow = (overrides: Record<string, unknown> = {}) => ({
  id: "b1",
  legalEntityId: "le1",
  name: "Head Office",
  code: "HO",
  address: null,
  latitude: null,
  longitude: null,
  geofenceRadiusMeters: null,
  maxAccuracyMeters: 100,
  status: "active",
  legalEntity: { id: "le1", name: "Acme Textiles" },
  _count: { employees: 0 },
  ...overrides,
});

const costCentreRow = (overrides: Record<string, unknown> = {}) => ({
  id: "c1",
  code: "OPS",
  name: "Operations",
  status: "active",
  _count: { employees: 0 },
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  writeAuditMock.mockReset();
  tx.$queryRaw.mockReset();
  tx.$queryRaw.mockResolvedValue([{ status: "active" }]);
  tenantPrismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
});

describe("lockOrgUnit", () => {
  it("locks the row for this tenant only and returns its status", async () => {
    tx.$queryRaw.mockResolvedValue([{ status: "inactive" }]);

    expect(await lockOrgUnit(tx as never, "Branch", "b1", "t1", "UPDATE")).toBe("inactive");

    const query = tx.$queryRaw.mock.calls[0]![0] as { sql: string; values: unknown[] };
    expect(query.sql).toContain('FROM "Branch"');
    expect(query.sql).toContain('"tenantId" = ');
    expect(query.sql).toMatch(/FOR UPDATE$/);
    expect(query.values).toEqual(["b1", "t1"]);
  });

  it("takes a shared lock for an assignment, and returns null for an id that is not this tenant's", async () => {
    tx.$queryRaw.mockResolvedValue([]);

    expect(await lockOrgUnit(tx as never, "CostCentre", "c-foreign", "t1", "SHARE")).toBeNull();
    expect((tx.$queryRaw.mock.calls[0]![0] as { sql: string }).sql).toMatch(/FOR SHARE$/);
  });
});

describe("legal entities", () => {
  it("lists with active-employee counts, sorted by name regardless of case", async () => {
    tx.legalEntity.findMany.mockResolvedValue([
      entityRow({ id: "le2", name: "zeta exports", _count: { employees: 2 } }),
      entityRow({ id: "le1", name: "Acme Textiles" }),
    ]);

    const items = await listLegalEntities();

    expect(tx.legalEntity.findMany).toHaveBeenCalledWith({
      include: { _count: { select: { employees: { where: { status: "active" } } } } },
    });
    expect(items.map((item) => [item.name, item.employeeCount])).toEqual([
      ["Acme Textiles", 0],
      ["zeta exports", 2],
    ]);
  });

  it("creates the entity and writes one legal_entity.create audit row through the same tx", async () => {
    tx.legalEntity.findFirst.mockResolvedValue(null);
    tx.legalEntity.create.mockResolvedValue(entityRow({ id: "le9", name: "Acme Exports", legalName: null, fiscalYearStartMonth: 1 }));

    const item = await createLegalEntity({ name: "Acme Exports", legalName: null, fiscalYearStartMonth: 1 }, ctx);

    expect(item).toMatchObject({ id: "le9", name: "Acme Exports", fiscalYearStartMonth: 1, status: "active" });
    expect(tx.legalEntity.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { tenantId: "t1", name: "Acme Exports", legalName: null, fiscalYearStartMonth: 1 } }),
    );
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: "t1",
      actorUserId: "u1",
      action: "legal_entity.create",
      recordType: "LegalEntity",
      recordId: "le9",
      diff: { name: { from: null, to: "Acme Exports" }, fiscalYearStartMonth: { from: null, to: 1 } },
    });
  });

  it("checks the name case-insensitively and rejects a duplicate as a field error, creating nothing", async () => {
    tx.legalEntity.findFirst.mockResolvedValue({ id: "le1" });

    await expect(createLegalEntity({ name: "acme textiles", legalName: null, fiscalYearStartMonth: 4 }, ctx)).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      field: "name",
    });
    expect(tx.legalEntity.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { name: { equals: "acme textiles", mode: "insensitive" } } }),
    );
    expect(tx.legalEntity.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("turns the unique-constraint backstop (a racing create) into the same field error", async () => {
    tx.legalEntity.findFirst.mockResolvedValue(null);
    tx.legalEntity.create.mockRejectedValue(prismaError("P2002"));

    await expect(createLegalEntity({ name: "Acme", legalName: null, fiscalYearStartMonth: 4 }, ctx)).rejects.toMatchObject({
      field: "name",
    });
  });

  it("rejects when the audit write fails, so the transaction rolls the insert back", async () => {
    tx.legalEntity.findFirst.mockResolvedValue(null);
    tx.legalEntity.create.mockResolvedValue(entityRow());
    writeAuditMock.mockRejectedValue(new Error("audit down"));

    await expect(createLegalEntity({ name: "Acme", legalName: null, fiscalYearStartMonth: 4 }, ctx)).rejects.toThrow("audit down");
  });

  it("diffs changed fields only", () => {
    const current = { name: "A", legalName: null, fiscalYearStartMonth: 4 };
    expect(diffLegalEntity(current, { name: "A", legalName: "A Ltd", fiscalYearStartMonth: 1 })).toEqual({
      legalName: { from: null, to: "A Ltd" },
      fiscalYearStartMonth: { from: 4, to: 1 },
    });
    expect(diffLegalEntity(current, current)).toEqual({});
  });

  it("updates with a diff-only audit row", async () => {
    tx.legalEntity.findUnique.mockResolvedValue(entityRow());
    tx.legalEntity.update.mockResolvedValue(entityRow({ fiscalYearStartMonth: 1 }));

    const item = await updateLegalEntity("le1", { name: "Acme Textiles", legalName: "Acme Textiles Pvt Ltd", fiscalYearStartMonth: 1 }, ctx);

    expect(item.fiscalYearStartMonth).toBe(1);
    expect(tx.legalEntity.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "le1" }, data: { fiscalYearStartMonth: 1 } }));
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "legal_entity.update",
        recordId: "le1",
        diff: { fiscalYearStartMonth: { from: 4, to: 1 } },
      }),
    );
    // The name did not change, so it is not re-checked for duplicates.
    expect(tx.legalEntity.findFirst).not.toHaveBeenCalled();
  });

  it("is a no-op — no update, no audit row — when nothing changed", async () => {
    tx.legalEntity.findUnique.mockResolvedValue(entityRow());

    await updateLegalEntity("le1", { name: "Acme Textiles", legalName: "Acme Textiles Pvt Ltd", fiscalYearStartMonth: 4 }, ctx);

    expect(tx.legalEntity.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("excludes itself from the duplicate check on rename, and 404s for an id the scoped client cannot see", async () => {
    tx.legalEntity.findUnique.mockResolvedValueOnce(entityRow());
    tx.legalEntity.findFirst.mockResolvedValue(null);
    tx.legalEntity.update.mockResolvedValue(entityRow({ name: "Acme" }));

    await updateLegalEntity("le1", { name: "Acme", legalName: "Acme Textiles Pvt Ltd", fiscalYearStartMonth: 4 }, ctx);
    expect(tx.legalEntity.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { name: { equals: "Acme", mode: "insensitive" }, NOT: { id: "le1" } } }),
    );

    tx.legalEntity.findUnique.mockResolvedValueOnce(null);
    await expect(
      updateLegalEntity("le-foreign", { name: "x", legalName: null, fiscalYearStartMonth: 4 }, ctx),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("refuses to deactivate an entity with active employees: 409 naming the count, nothing written", async () => {
    tx.legalEntity.findUnique.mockResolvedValue(entityRow());
    tx.employee.count.mockResolvedValue(3);

    await expect(setLegalEntityStatus("le1", "inactive", ctx)).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      message: expect.stringContaining("3 active employees"),
    });
    expect(tx.employee.count).toHaveBeenCalledWith({ where: { legalEntityId: "le1", status: "active" } });
    expect(tx.legalEntity.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("names a single employee in the singular", async () => {
    tx.legalEntity.findUnique.mockResolvedValue(entityRow());
    tx.employee.count.mockResolvedValue(1);

    await expect(setLegalEntityStatus("le1", "inactive", ctx)).rejects.toMatchObject({
      message: expect.stringContaining("1 active employee."),
    });
  });

  it("locks the row before counting, then deactivates and writes one legal_entity.deactivate audit row", async () => {
    tx.legalEntity.findUnique.mockResolvedValue(entityRow());
    tx.employee.count.mockResolvedValue(0);
    tx.legalEntity.update.mockResolvedValue(entityRow({ status: "inactive" }));

    const item = await setLegalEntityStatus("le1", "inactive", ctx);

    expect(item.status).toBe("inactive");
    const lockOrder = tx.$queryRaw.mock.invocationCallOrder[0]!;
    expect(lockOrder).toBeLessThan(tx.employee.count.mock.invocationCallOrder[0]!);
    expect((tx.$queryRaw.mock.calls[0]![0] as { sql: string }).sql).toMatch(/FOR UPDATE$/);
    // The role-administration lock comes first (as in the override service), so the two can never deadlock.
    expect(tx.$executeRaw.mock.invocationCallOrder[0]!).toBeLessThan(lockOrder);
    expect((tx.$executeRaw.mock.calls[0] as unknown as [TemplateStringsArray])[0].join("")).toContain("pg_advisory_xact_lock");
    expect(tx.userPermissionOverride.findMany).toHaveBeenCalledWith({ where: { scopeEntityId: "le1", effect: "allow", revokedAt: null }, select: { userId: true } });
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: "t1",
      actorUserId: "u1",
      action: "legal_entity.deactivate",
      recordType: "LegalEntity",
      recordId: "le1",
      diff: { status: { from: "active", to: "inactive" } },
    });
  });

  it("reactivates without any employee check", async () => {
    tx.legalEntity.findUnique.mockResolvedValue(entityRow({ status: "inactive" }));
    tx.legalEntity.update.mockResolvedValue(entityRow());

    await setLegalEntityStatus("le1", "active", ctx);

    expect(tx.employee.count).not.toHaveBeenCalled();
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "legal_entity.reactivate", diff: { status: { from: "inactive", to: "active" } } }),
    );
  });

  it("is a no-op when the entity already has the requested status", async () => {
    tx.legalEntity.findUnique.mockResolvedValue(entityRow({ status: "inactive" }));

    await setLegalEntityStatus("le1", "inactive", ctx);

    expect(tx.legalEntity.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("404s on a status change for an id that is not this tenant's", async () => {
    tx.legalEntity.findUnique.mockResolvedValue(null);

    await expect(setLegalEntityStatus("le-foreign", "inactive", ctx)).rejects.toMatchObject({ status: 404 });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });
});

describe("branches", () => {
  it("lists grouped by legal entity name, then branch name", async () => {
    tx.branch.findMany.mockResolvedValue([
      branchRow({ id: "b3", name: "Warehouse", legalEntity: { id: "le2", name: "Zeta" } }),
      branchRow({ id: "b2", name: "Plant" }),
      branchRow({ id: "b1", name: "Head Office" }),
    ]);

    const items = await listBranches();

    expect(items.map((item) => item.id)).toEqual(["b1", "b2", "b3"]);
    expect(items[0]).toMatchObject({ legalEntity: { id: "le1", name: "Acme Textiles" }, employeeCount: 0 });
  });

  it("creates a branch under an active legal entity and audits it", async () => {
    tx.legalEntity.findUnique.mockResolvedValue({ id: "le1" });
    tx.branch.findFirst.mockResolvedValue(null);
    tx.branch.create.mockResolvedValue(branchRow({ id: "b9", name: "Plant", code: null }));

    const item = await createBranch({ legalEntityId: "le1", name: "Plant", code: null, address: null, latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 }, ctx);

    expect(item).toMatchObject({ id: "b9", name: "Plant" });
    expect(tx.branch.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { tenantId: "t1", legalEntityId: "le1", name: "Plant", code: null, address: null, latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 } }),
    );
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: "t1",
      actorUserId: "u1",
      action: "branch.create",
      recordType: "Branch",
      recordId: "b9",
      diff: { legalEntityId: { from: null, to: "le1" }, name: { from: null, to: "Plant" }, maxAccuracyMeters: { from: null, to: 100 } },
    });
  });

  it("rejects a legal entity that is not this tenant's, or is inactive, as a field error", async () => {
    tx.legalEntity.findUnique.mockResolvedValueOnce(null);
    await expect(createBranch({ legalEntityId: "le-foreign", name: "Plant", code: null, address: null, latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 }, ctx)).rejects.toMatchObject({
      status: 400,
      field: "legalEntityId",
    });

    tx.legalEntity.findUnique.mockResolvedValueOnce({ id: "le1" });
    tx.$queryRaw.mockResolvedValue([{ status: "inactive" }]);
    await expect(createBranch({ legalEntityId: "le1", name: "Plant", code: null, address: null, latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 }, ctx)).rejects.toMatchObject({
      field: "legalEntityId",
      message: "That legal entity is inactive",
    });
    expect(tx.branch.create).not.toHaveBeenCalled();
  });

  it("rejects a duplicate name within the same legal entity, case-insensitively", async () => {
    tx.legalEntity.findUnique.mockResolvedValue({ id: "le1" });
    tx.branch.findFirst.mockResolvedValue({ id: "b1" });

    await expect(createBranch({ legalEntityId: "le1", name: "head office", code: null, address: null, latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 }, ctx)).rejects.toMatchObject({
      status: 400,
      field: "name",
    });
    expect(tx.branch.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { legalEntityId: "le1", name: { equals: "head office", mode: "insensitive" } } }),
    );
    expect(tx.branch.create).not.toHaveBeenCalled();
  });

  it("turns a racing create into the same field error", async () => {
    tx.legalEntity.findUnique.mockResolvedValue({ id: "le1" });
    tx.branch.findFirst.mockResolvedValue(null);
    tx.branch.create.mockRejectedValue(prismaError("P2002"));

    await expect(createBranch({ legalEntityId: "le1", name: "Plant", code: null, address: null, latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 }, ctx)).rejects.toMatchObject({
      field: "name",
    });
  });

  it("diffs changed fields only", () => {
    expect(diffBranch({ name: "A", code: null, address: null, latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 }, { name: "A", code: "A1", address: "Surat", latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 })).toEqual({
      code: { from: null, to: "A1" },
      address: { from: null, to: "Surat" },
    });
  });

  it("edits name, code and address but never the legal entity, scoping the duplicate check to the branch's own entity", async () => {
    tx.branch.findUnique.mockResolvedValue(branchRow());
    tx.branch.findFirst.mockResolvedValue(null);
    tx.branch.update.mockResolvedValue(branchRow({ name: "Registered Office", address: "Surat", latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 }));

    await updateBranch("b1", { name: "Registered Office", code: "HO", address: "Surat", latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 }, ctx);

    expect(tx.branch.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ legalEntityId: "le1", NOT: { id: "b1" } }) }),
    );
    expect(tx.branch.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { name: "Registered Office", address: "Surat" } }),
    );
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "branch.update",
        diff: { name: { from: "Head Office", to: "Registered Office" }, address: { from: null, to: "Surat" } },
      }),
    );
  });

  it("is a no-op when nothing changed, and 404s for an unknown id", async () => {
    tx.branch.findUnique.mockResolvedValueOnce(branchRow());
    await updateBranch("b1", { name: "Head Office", code: "HO", address: null, latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 }, ctx);
    expect(tx.branch.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();

    tx.branch.findUnique.mockResolvedValueOnce(null);
    await expect(updateBranch("b-foreign", { name: "x", code: null, address: null, latitude: null, longitude: null, geofenceRadiusMeters: null, maxAccuracyMeters: 100 }, ctx)).rejects.toMatchObject({ status: 404 });
  });

  it("refuses to deactivate a branch with active employees and writes nothing", async () => {
    tx.branch.findUnique.mockResolvedValue(branchRow());
    tx.employee.count.mockResolvedValue(2);

    await expect(setBranchStatus("b1", "inactive", ctx)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("2 active employees"),
    });
    expect(tx.employee.count).toHaveBeenCalledWith({ where: { branchId: "b1", status: "active" } });
    expect(tx.branch.update).not.toHaveBeenCalled();
  });

  it("deactivates an empty branch with a branch.deactivate audit row", async () => {
    tx.branch.findUnique.mockResolvedValue(branchRow());
    tx.employee.count.mockResolvedValue(0);
    tx.branch.update.mockResolvedValue(branchRow({ status: "inactive" }));

    await setBranchStatus("b1", "inactive", ctx);

    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "branch.deactivate", recordType: "Branch", recordId: "b1" }),
    );
  });
});

describe("cost centres", () => {
  it("lists sorted by code", async () => {
    tx.costCentre.findMany.mockResolvedValue([costCentreRow({ id: "c2", code: "OPS" }), costCentreRow({ id: "c1", code: "adm" })]);

    expect((await listCostCentres()).map((item) => item.code)).toEqual(["adm", "OPS"]);
  });

  it("creates with a cost_centre.create audit row", async () => {
    tx.costCentre.findFirst.mockResolvedValue(null);
    tx.costCentre.create.mockResolvedValue(costCentreRow({ id: "c9", code: "FIN", name: "Finance" }));

    await createCostCentre({ code: "FIN", name: "Finance" }, ctx);

    expect(tx.costCentre.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { tenantId: "t1", code: "FIN", name: "Finance" } }),
    );
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: "t1",
      actorUserId: "u1",
      action: "cost_centre.create",
      recordType: "CostCentre",
      recordId: "c9",
      diff: { code: { from: null, to: "FIN" }, name: { from: null, to: "Finance" } },
    });
  });

  it("identifies a cost centre by its code: a duplicate code is a field error, a repeated name is fine", async () => {
    tx.costCentre.findFirst.mockResolvedValue({ id: "c1" });
    await expect(createCostCentre({ code: "ops", name: "Anything" }, ctx)).rejects.toMatchObject({
      status: 400,
      field: "code",
    });
    expect(tx.costCentre.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { code: { equals: "ops", mode: "insensitive" } } }),
    );

    tx.costCentre.findFirst.mockResolvedValue(null);
    tx.costCentre.create.mockResolvedValue(costCentreRow({ id: "c2", code: "OPS2", name: "Operations" }));
    await expect(createCostCentre({ code: "OPS2", name: "Operations" }, ctx)).resolves.toMatchObject({ id: "c2" });
  });

  it("turns a racing create into the same field error", async () => {
    tx.costCentre.findFirst.mockResolvedValue(null);
    tx.costCentre.create.mockRejectedValue(prismaError("P2002"));

    await expect(createCostCentre({ code: "OPS", name: "Operations" }, ctx)).rejects.toMatchObject({ field: "code" });
  });

  it("updates with a diff-only audit row, and is a no-op when unchanged", async () => {
    tx.costCentre.findUnique.mockResolvedValue(costCentreRow());
    tx.costCentre.update.mockResolvedValue(costCentreRow({ name: "Plant operations" }));

    await updateCostCentre("c1", { code: "OPS", name: "Plant operations" }, ctx);
    expect(tx.costCentre.update).toHaveBeenCalledWith(expect.objectContaining({ data: { name: "Plant operations" } }));
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "cost_centre.update", diff: { name: { from: "Operations", to: "Plant operations" } } }),
    );

    vi.clearAllMocks();
    tx.costCentre.findUnique.mockResolvedValue(costCentreRow());
    await updateCostCentre("c1", { code: "OPS", name: "Operations" }, ctx);
    expect(tx.costCentre.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("diffs changed fields only", () => {
    expect(diffCostCentre({ code: "A", name: "x" }, { code: "B", name: "x" })).toEqual({ code: { from: "A", to: "B" } });
  });

  it("refuses to deactivate with active employees (409, count named) and deactivates an empty one", async () => {
    tx.costCentre.findUnique.mockResolvedValue(costCentreRow());
    tx.employee.count.mockResolvedValueOnce(4);
    await expect(setCostCentreStatus("c1", "inactive", ctx)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("4 active employees"),
    });
    expect(tx.employee.count).toHaveBeenCalledWith({ where: { costCentreId: "c1", status: "active" } });
    expect(tx.costCentre.update).not.toHaveBeenCalled();

    tx.employee.count.mockResolvedValueOnce(0);
    tx.costCentre.update.mockResolvedValue(costCentreRow({ status: "inactive" }));
    await setCostCentreStatus("c1", "inactive", ctx);
    expect(writeAuditMock).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "cost_centre.deactivate" }));
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, tenantPrismaMock, writeAuditMock } = vi.hoisted(() => {
  const delegate = () => ({
    findMany: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  });
  // Feature 47: a department delete also checks for resignation-chain history.
  const tx = { department: delegate(), designation: delegate(), approvalChain: { count: vi.fn() } };
  return {
    tx,
    tenantPrismaMock: {
      department: tx.department,
      designation: tx.designation,
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown, _options?: unknown) => callback(tx)),
    },
    writeAuditMock: vi.fn(),
  };
});

// tenantTransaction() is the interactive-transaction helper; the mock forwards it to the same spy the
// assertions below read, so "a transaction was (not) opened" and its options are checked as before.
vi.mock("../../lib/tenant-scope.js", () => ({
  tenantPrisma: tenantPrismaMock,
  tenantTransaction: (callback: (client: unknown) => unknown, options?: unknown) => tenantPrismaMock.$transaction(callback, options),
}));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));

import { Prisma } from "../../generated/prisma/client.js";
import { createOrg, deleteOrg, listOrg, renameOrg } from "./org-service.js";

const ctx = { tenantId: "t1", actorUserId: "u1" };
const row = (id: string, name: string, employees = 0) => ({ id, name, _count: { employees } });

beforeEach(() => {
  vi.clearAllMocks();
  writeAuditMock.mockReset();
  tenantPrismaMock.$transaction.mockImplementation(async (callback: (client: typeof tx) => unknown) => callback(tx));
  tx.approvalChain.count.mockResolvedValue(0);
});

describe("listOrg", () => {
  it("returns employee counts, sorted alphabetically regardless of case", async () => {
    tx.department.findMany.mockResolvedValue([row("d1", "sales", 3), row("d2", "Accounts", 0), row("d3", "Production", 12)]);

    const items = await listOrg("department");

    expect(items).toEqual([
      // Feature 47: departments carry their head (none assigned here).
      { id: "d2", name: "Accounts", employeeCount: 0, head: null },
      { id: "d3", name: "Production", employeeCount: 12, head: null },
      { id: "d1", name: "sales", employeeCount: 3, head: null },
    ]);
  });

  it("reads the designation delegate for kind=designation", async () => {
    tx.designation.findMany.mockResolvedValue([row("g1", "Helper", 4)]);

    expect(await listOrg("designation")).toEqual([{ id: "g1", name: "Helper", employeeCount: 4 }]);
    expect(tx.department.findMany).not.toHaveBeenCalled();
  });
});

describe("createOrg", () => {
  it("creates the row and writes one <kind>.create audit row through the same tx", async () => {
    tx.department.findFirst.mockResolvedValue(null);
    tx.department.create.mockResolvedValue({ id: "d9", name: "Stores" });

    const item = await createOrg("department", "Stores", ctx);

    expect(item).toEqual({ id: "d9", name: "Stores", employeeCount: 0, head: null });
    expect(tx.department.create).toHaveBeenCalledWith({ data: { tenantId: "t1", name: "Stores" } });
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: "t1",
      actorUserId: "u1",
      action: "department.create",
      recordType: "Department",
      recordId: "d9",
      diff: { name: { from: null, to: "Stores" } },
    });
  });

  it("uses designation.create for designations", async () => {
    tx.designation.findFirst.mockResolvedValue(null);
    tx.designation.create.mockResolvedValue({ id: "g9", name: "Cutter" });

    await createOrg("designation", "Cutter", ctx);

    expect(writeAuditMock.mock.calls[0]![1]).toMatchObject({ action: "designation.create", recordType: "Designation" });
  });

  it("rejects a duplicate name case-insensitively, creating and auditing nothing", async () => {
    tx.department.findFirst.mockResolvedValue({ id: "d1", name: "Sales" });

    await expect(createOrg("department", "sales", ctx)).rejects.toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "A department with this name already exists",
    });
    expect(tx.department.findFirst).toHaveBeenCalledWith({ where: { name: { equals: "sales", mode: "insensitive" } } });
    expect(tx.department.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("turns a unique-constraint race (P2002) into the same field error, not a 500", async () => {
    tx.department.findFirst.mockResolvedValue(null);
    tx.department.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" }),
    );

    await expect(createOrg("department", "Stores", ctx)).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
  });

  it("lets an audit failure reject the whole call (the real tx rolls the insert back)", async () => {
    tx.department.findFirst.mockResolvedValue(null);
    tx.department.create.mockResolvedValue({ id: "d9", name: "Stores" });
    writeAuditMock.mockRejectedValue(new Error("audit insert failed"));

    await expect(createOrg("department", "Stores", ctx)).rejects.toThrow("audit insert failed");
  });
});

describe("renameOrg", () => {
  it("renames and writes a <kind>.update audit row with a from/to diff", async () => {
    tx.department.findUnique.mockResolvedValue(row("d1", "Sales", 31));
    tx.department.findFirst.mockResolvedValue(null);
    tx.department.update.mockResolvedValue({ id: "d1", name: "Sales & Marketing" });

    const item = await renameOrg("department", "d1", "Sales & Marketing", ctx);

    expect(item).toEqual({ id: "d1", name: "Sales & Marketing", employeeCount: 31, head: null });
    expect(tx.department.update).toHaveBeenCalledWith({ where: { id: "d1" }, data: { name: "Sales & Marketing" } });
    expect(writeAuditMock.mock.calls[0]![1]).toMatchObject({
      action: "department.update",
      recordId: "d1",
      diff: { name: { from: "Sales", to: "Sales & Marketing" } },
    });
  });

  it("excludes the row itself from the duplicate check, so a case-only rename is allowed", async () => {
    tx.department.findUnique.mockResolvedValue(row("d1", "sales", 2));
    tx.department.findFirst.mockResolvedValue(null);
    tx.department.update.mockResolvedValue({ id: "d1", name: "Sales" });

    await renameOrg("department", "d1", "Sales", ctx);

    expect(tx.department.findFirst).toHaveBeenCalledWith({
      where: { name: { equals: "Sales", mode: "insensitive" }, NOT: { id: "d1" } },
    });
    expect(tx.department.update).toHaveBeenCalled();
  });

  it("is a no-op for an unchanged name: no update, no audit row", async () => {
    tx.department.findUnique.mockResolvedValue(row("d1", "Sales", 31));

    const item = await renameOrg("department", "d1", "Sales", ctx);

    expect(item).toEqual({ id: "d1", name: "Sales", employeeCount: 31, head: null });
    expect(tx.department.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("rejects a name another row already has", async () => {
    tx.department.findUnique.mockResolvedValue(row("d1", "Sales"));
    tx.department.findFirst.mockResolvedValue({ id: "d2", name: "Quality" });

    await expect(renameOrg("department", "d1", "Quality", ctx)).rejects.toMatchObject({ status: 400 });
    expect(tx.department.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("404s an id the tenant-scoped lookup can't see (missing or another tenant's)", async () => {
    tx.department.findUnique.mockResolvedValue(null);

    await expect(renameOrg("department", "other-tenants-id", "X", ctx)).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    expect(tx.department.update).not.toHaveBeenCalled();
  });
});

describe("deleteOrg", () => {
  it("deletes an unused row and writes one <kind>.delete audit row", async () => {
    tx.department.findUnique.mockResolvedValue(row("d6", "Maintenance", 0));

    await deleteOrg("department", "d6", ctx);

    expect(tx.department.delete).toHaveBeenCalledWith({ where: { id: "d6" } });
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock.mock.calls[0]![1]).toMatchObject({
      action: "department.delete",
      recordId: "d6",
      diff: { name: { from: "Maintenance", to: null } },
    });
  });

  it("refuses a row in use with 409, naming the count, and deletes/audits nothing", async () => {
    tx.department.findUnique.mockResolvedValue(row("d1", "Production", 142));

    await expect(deleteOrg("department", "d1", ctx)).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      message: "This department is used by 142 employees and can't be deleted.",
    });
    expect(tx.department.delete).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("uses singular wording for exactly one employee", async () => {
    tx.designation.findUnique.mockResolvedValue(row("g1", "Cutter", 1));

    await expect(deleteOrg("designation", "g1", ctx)).rejects.toMatchObject({
      message: "This designation is used by 1 employee and can't be deleted.",
    });
  });

  it("turns a foreign-key violation (assignment raced past the count check) into the same 409, with no audit row", async () => {
    tx.department.findUnique.mockResolvedValue(row("d1", "Production", 0));
    tx.department.delete.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", { code: "P2003", clientVersion: "test" }),
    );

    await expect(deleteOrg("department", "d1", ctx)).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      message: "This department is used by employees and can't be deleted.",
    });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("does the same for a designation", async () => {
    tx.designation.findUnique.mockResolvedValue(row("g1", "Cutter", 0));
    tx.designation.delete.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", { code: "P2003", clientVersion: "test" }),
    );

    await expect(deleteOrg("designation", "g1", ctx)).rejects.toMatchObject({
      status: 409,
      message: "This designation is used by employees and can't be deleted.",
    });
  });

  it("does not swallow other errors from the delete (only P2003 becomes a 409)", async () => {
    tx.department.findUnique.mockResolvedValue(row("d1", "Production", 0));
    tx.department.delete.mockRejectedValue(new Error("connection lost"));

    await expect(deleteOrg("department", "d1", ctx)).rejects.toThrow("connection lost");
  });

  it("404s an id the tenant-scoped lookup can't see", async () => {
    tx.department.findUnique.mockResolvedValue(null);

    await expect(deleteOrg("department", "nope", ctx)).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(tx.department.delete).not.toHaveBeenCalled();
  });
});

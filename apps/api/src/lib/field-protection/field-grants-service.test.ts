import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, tenantPrismaMock, writeAuditMock } = vi.hoisted(() => {
  const tx = { fieldGrant: { create: vi.fn() } };
  return {
    tx,
    tenantPrismaMock: {
      ...tx,
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    },
    writeAuditMock: vi.fn(),
  };
});

vi.mock("../tenant-scope.js", () => ({
  tenantTransaction: (callback: (client: unknown) => unknown) => tenantPrismaMock.$transaction(callback),
}));
vi.mock("../audit.js", () => ({ writeAudit: writeAuditMock }));

import { createFieldGrant } from "./field-grants-service.js";

const ctx = { tenantId: "tenant-a", actorUserId: "user-admin" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("createFieldGrant", () => {
  it("creates the grant and writes a field_grant.create audit row with the reason, in the same transaction", async () => {
    const row = { id: "grant-1", userId: "user-2", group: "bank", reason: "Resolving a payroll dispute", grantedBy: "user-admin", grantedAt: new Date(), expiresAt: null };
    tx.fieldGrant.create.mockResolvedValue(row);

    const result = await createFieldGrant({ userId: "user-2", group: "bank", reason: "Resolving a payroll dispute" }, ctx);

    expect(result).toBe(row);
    expect(tx.fieldGrant.create).toHaveBeenCalledWith({
      data: {
        tenantId: "tenant-a",
        userId: "user-2",
        group: "bank",
        reason: "Resolving a payroll dispute",
        grantedBy: "user-admin",
        expiresAt: null,
      },
    });
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-a",
      actorUserId: "user-admin",
      action: "field_grant.create",
      recordType: "FieldGrant",
      recordId: "grant-1",
      diff: { group: { from: null, to: "bank" }, userId: { from: null, to: "user-2" } },
      reason: "Resolving a payroll dispute",
    });
  });

  it("passes expiresAt through when given", async () => {
    const expiresAt = new Date("2026-12-31T00:00:00Z");
    tx.fieldGrant.create.mockResolvedValue({ id: "grant-1" });

    await createFieldGrant({ userId: "user-2", group: "medical", reason: "Fit-to-work review", expiresAt }, ctx);

    expect(tx.fieldGrant.create).toHaveBeenCalledWith({ data: expect.objectContaining({ expiresAt }) });
  });

  it("refuses a self-grant with 409, before ever opening a transaction", async () => {
    await expect(
      createFieldGrant({ userId: ctx.actorUserId, group: "salary", reason: "Just curious" }, ctx),
    ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });

    expect(tenantPrismaMock.$transaction).not.toHaveBeenCalled();
    expect(tx.fieldGrant.create).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });
});

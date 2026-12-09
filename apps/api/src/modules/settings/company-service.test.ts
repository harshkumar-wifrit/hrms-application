import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateCompanyInput } from "@hrms/shared";

const { tx, prismaMock, writeAuditMock } = vi.hoisted(() => {
  const tx = { tenant: { findUnique: vi.fn(), update: vi.fn() }, legalEntity: { count: vi.fn() }, jobSchedule: { updateMany: vi.fn() } };
  return {
    tx,
    prismaMock: {
      tenant: tx.tenant,
      legalEntity: tx.legalEntity,
      $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
    },
    writeAuditMock: vi.fn(),
  };
});

vi.mock("../../lib/tenant-scope.js", () => ({
  tenantPrisma: prismaMock,
  tenantTransaction: (callback: (client: unknown) => unknown) => prismaMock.$transaction(callback),
}));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));

import { diffCompany, getCompany, updateCompany } from "./company-service.js";

const ctx = { tenantId: "tenant-a", actorUserId: "admin-1" };

const stored = {
  id: "tenant-a",
  name: "Acme Textiles",
  slug: "acme",
  timezone: "Asia/Kolkata",
  address: "12 Mill Road, Surat",
  contactEmail: "hello@acme.in",
  contactPhone: "+91 98765 43210",
};

const input = (overrides: Partial<UpdateCompanyInput> = {}): UpdateCompanyInput => ({
  name: stored.name,
  timezone: stored.timezone,
  address: stored.address,
  contactEmail: stored.contactEmail,
  contactPhone: stored.contactPhone,
  ...overrides,
});

describe("diffCompany", () => {
  it("is empty when nothing changed", () => {
    expect(diffCompany(stored, input())).toEqual({});
  });

  it("lists only the changed fields as { from, to }", () => {
    expect(diffCompany(stored, input({ timezone: "Asia/Dubai", address: null }))).toEqual({
      timezone: { from: "Asia/Kolkata", to: "Asia/Dubai" },
      address: { from: "12 Mill Road, Surat", to: null },
    });
  });
});

describe("getCompany", () => {
  beforeEach(() => {
    tx.tenant.findUnique.mockReset();
    tx.legalEntity.count.mockReset();
    tx.legalEntity.count.mockResolvedValue(1);
  });

  it("reads the tenant by the id it was given and never returns the id or other internals", async () => {
    tx.tenant.findUnique.mockResolvedValue({ ...stored, status: "active" });

    const company = await getCompany("tenant-a");

    expect(tx.tenant.findUnique).toHaveBeenCalledWith({ where: { id: "tenant-a" } });
    expect(company).toEqual({
      name: stored.name,
      slug: stored.slug,
      timezone: stored.timezone,
      address: stored.address,
      contactEmail: stored.contactEmail,
      contactPhone: stored.contactPhone,
      legalEntityCount: 1,
    });
  });

  it("counts only active legal entities", async () => {
    tx.tenant.findUnique.mockResolvedValue({ ...stored, status: "active" });
    tx.legalEntity.count.mockResolvedValue(3);

    const company = await getCompany("tenant-a");

    expect(tx.legalEntity.count).toHaveBeenCalledWith({ where: { status: "active" } });
    expect(company.legalEntityCount).toBe(3);
  });

  it("404s when the tenant does not exist", async () => {
    tx.tenant.findUnique.mockResolvedValue(null);
    await expect(getCompany("nope")).rejects.toMatchObject({ status: 404 });
  });
});

describe("updateCompany", () => {
  beforeEach(() => {
    tx.tenant.findUnique.mockReset();
    tx.tenant.update.mockReset();
    tx.legalEntity.count.mockReset();
    tx.legalEntity.count.mockResolvedValue(2);
    tx.jobSchedule.updateMany.mockReset();
    tx.jobSchedule.updateMany.mockResolvedValue({ count: 0 });
    writeAuditMock.mockReset();
  });

  // Section 15: inherited schedules move with the company timezone, in the same transaction. The update is scoped to the
  // caller's tenant and to schedules still on the old zone, so a schedule given its own zone is never touched.
  it("moves the schedules that inherited the old company timezone, and only those, with the tenant change", async () => {
    tx.tenant.findUnique.mockResolvedValue(stored);
    tx.tenant.update.mockResolvedValue({ ...stored, timezone: "Asia/Dubai" });
    tx.jobSchedule.updateMany.mockResolvedValue({ count: 11 });

    await updateCompany(input({ timezone: "Asia/Dubai" }), ctx);

    expect(tx.jobSchedule.updateMany).toHaveBeenCalledWith({
      where: { tenantId: "tenant-a", timezone: stored.timezone },
      data: { timezone: "Asia/Dubai" },
    });
    const diff = writeAuditMock.mock.calls[0]?.[1].diff as Record<string, { to: unknown }>;
    expect(diff.jobScheduleTimezones?.to).toBe("Asia/Dubai (11 schedules)");
  });

  it("does not touch schedules when the timezone is unchanged", async () => {
    tx.tenant.findUnique.mockResolvedValue(stored);
    tx.tenant.update.mockResolvedValue({ ...stored, name: "Renamed" });

    await updateCompany(input({ name: "Renamed" }), ctx);

    expect(tx.jobSchedule.updateMany).not.toHaveBeenCalled();
  });

  it("updates the row for the session's tenant and writes one company.update audit row with the diff", async () => {
    tx.tenant.findUnique.mockResolvedValue(stored);
    tx.tenant.update.mockResolvedValue({ ...stored, timezone: "Asia/Dubai" });

    const company = await updateCompany(input({ timezone: "Asia/Dubai" }), ctx);

    expect(tx.tenant.update).toHaveBeenCalledWith({
      where: { id: "tenant-a" },
      data: {
        name: stored.name,
        timezone: "Asia/Dubai",
        address: stored.address,
        contactEmail: stored.contactEmail,
        contactPhone: stored.contactPhone,
      },
    });
    expect(writeAuditMock).toHaveBeenCalledTimes(1);
    expect(writeAuditMock).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-a",
      actorUserId: "admin-1",
      action: "company.update",
      recordType: "Tenant",
      recordId: "tenant-a",
      diff: {
        timezone: { from: "Asia/Kolkata", to: "Asia/Dubai" },
        jobScheduleTimezones: { from: "Asia/Kolkata", to: "Asia/Dubai (0 schedules)" },
      },
    });
    expect(company.timezone).toBe("Asia/Dubai");
    expect(company.legalEntityCount).toBe(2);
  });

  it("is a no-op when nothing changed: no write and no audit row", async () => {
    tx.tenant.findUnique.mockResolvedValue(stored);

    const company = await updateCompany(input(), ctx);

    expect(tx.tenant.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
    expect(company.name).toBe(stored.name);
  });

  it("writes the audit row inside the same transaction as the update", async () => {
    tx.tenant.findUnique.mockResolvedValue(stored);
    tx.tenant.update.mockResolvedValue({ ...stored, name: "Acme Textiles Pvt Ltd" });

    await updateCompany(input({ name: "Acme Textiles Pvt Ltd" }), ctx);

    expect(prismaMock.$transaction).toHaveBeenCalled();
    expect(writeAuditMock.mock.calls[0]?.[0]).toBe(tx);
  });

  it("rejects when the audit write fails, so the transaction rolls the update back", async () => {
    tx.tenant.findUnique.mockResolvedValue(stored);
    tx.tenant.update.mockResolvedValue({ ...stored, name: "New" });
    writeAuditMock.mockRejectedValue(new Error("audit down"));

    await expect(updateCompany(input({ name: "New" }), ctx)).rejects.toThrow("audit down");
  });

  it("404s when the tenant row is gone", async () => {
    tx.tenant.findUnique.mockResolvedValue(null);
    await expect(updateCompany(input({ name: "New" }), ctx)).rejects.toMatchObject({ status: 404 });
    expect(tx.tenant.update).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, prismaMock, writeAuditMock } = vi.hoisted(() => {
  const tx = { notificationPreference: { findFirst: vi.fn(), update: vi.fn(), create: vi.fn() } };
  return {
    tx,
    prismaMock: {
      notificationPreference: { findMany: vi.fn() },
      // Spec 45: the company's quiet hours and digest defaults, and the user's own row.
      tenant: { findUnique: vi.fn() },
      notificationUserSetting: { findFirst: vi.fn() },
    },
    writeAuditMock: vi.fn(),
  };
});

vi.mock("../../lib/tenant-scope.js", () => ({
  getTenantContext: () => ({ tenantId: "tenant-a" }),
  tenantPrisma: prismaMock,
  tenantTransaction: (callback: (client: unknown) => unknown) => callback(tx),
}));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));

import { MANDATORY_NOTIFICATION_REASON, type UpdateNotificationPreferencesInput } from "@hrms/shared";
import { getPreferences, updatePreferences } from "./preference-service.js";

const ctx = { tenantId: "tenant-a", userId: "user-1" };
const change = (value: Partial<NonNullable<UpdateNotificationPreferencesInput["changes"]>[number]>) => ({ changes: [value] }) as UpdateNotificationPreferencesInput;

beforeEach(() => {
  prismaMock.notificationPreference.findMany.mockReset().mockResolvedValue([]);
  prismaMock.tenant.findUnique.mockReset().mockResolvedValue({
    timezone: "Asia/Kolkata",
    notifyQuietHoursEnabled: false,
    notifyQuietFrom: "21:00",
    notifyQuietTo: "08:00",
    notifyDigestDefault: false,
    notifyDigestSendAt: "08:30",
  });
  prismaMock.notificationUserSetting.findFirst.mockReset().mockResolvedValue(null);
  tx.notificationPreference.findFirst.mockReset().mockResolvedValue(null);
  tx.notificationPreference.update.mockReset();
  tx.notificationPreference.create.mockReset();
  writeAuditMock.mockReset();
});

describe("getPreferences", () => {
  it("lists every notification type with everything on by default", async () => {
    const { items, mandatoryReason } = await getPreferences("user-1");

    expect(items.map((item) => item.type)).toEqual(["NT-07", "NT-09", "NT-08", "ATTENDANCE-AUTO-CLOCK-OUT", "ATTENDANCE-AUTO-CLOCK-OUT-SELF", "NT-21", "NT-21-WITHDRAWN", "NT-01", "NT-02", "NT-03", "NT-04", "NT-05", "NT-06", "NT-12", "NT-24", "NT-19", "NT-19-DUE", "NT-19-OVERDUE", "NT-19-RETURNED", "NT-19-RESCHEDULED", "HOLIDAY-PICK-REVOKED", "USER-PERMISSION-CHANGED", "OWNER-ACTIVITY", "OWNER-SECURITY-ACTIVITY"]);
    expect(items.find((item) => item.type === "NT-01")).toMatchObject({ inApp: true, email: true, mandatory: false, hasInApp: true, hasEmail: true });
    expect(mandatoryReason).toBe(MANDATORY_NOTIFICATION_REASON);
    expect(prismaMock.notificationPreference.findMany).toHaveBeenCalledWith({ where: { userId: "user-1" }, select: expect.any(Object) });
  });

  it("shows the user's own choice, the category's choice when there is no row for the type, and the type row over both", async () => {
    prismaMock.notificationPreference.findMany.mockResolvedValue([
      { type: null, category: "approval", inApp: true, email: false },
      { type: "NT-02", category: null, inApp: false, email: true },
    ]);

    const { items } = await getPreferences("user-1");
    const byType = Object.fromEntries(items.map((item) => [item.type, item]));

    expect(byType["NT-01"]).toMatchObject({ inApp: true, email: false });
    expect(byType["NT-02"]).toMatchObject({ inApp: false, email: true });
  });

  it("shows the mandatory types locked and on, whatever is stored", async () => {
    prismaMock.notificationPreference.findMany.mockResolvedValue([{ type: "NT-06", category: null, inApp: false, email: false }]);

    const nt06 = (await getPreferences("user-1")).items.find((item) => item.type === "NT-06");

    expect(nt06).toMatchObject({ mandatory: true, category: "security", inApp: true, email: true });
  });

  it("a type without an in-app channel shows no in-app choice (NT-05 is email only)", async () => {
    const nt05 = (await getPreferences("user-1")).items.find((item) => item.type === "NT-05");
    expect(nt05).toMatchObject({ hasInApp: false, inApp: false, hasEmail: true, email: true, mandatory: true });
  });
});

describe("updatePreferences: NTF-002", () => {
  it("saves a non-mandatory choice, creating the row on first use", async () => {
    await updatePreferences(change({ type: "NT-01", email: false }), ctx);

    expect(tx.notificationPreference.create).toHaveBeenCalledWith({
      data: { tenantId: "tenant-a", userId: "user-1", type: "NT-01", category: null, email: false },
    });
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("changes only the channel named, on a row that exists", async () => {
    tx.notificationPreference.findFirst.mockResolvedValue({ id: "p-1" });

    await updatePreferences(change({ type: "NT-01", inApp: false }), ctx);

    expect(tx.notificationPreference.update).toHaveBeenCalledWith({ where: { id: "p-1" }, data: { inApp: false } });
    expect(tx.notificationPreference.create).not.toHaveBeenCalled();
  });

  it("a whole category can be set", async () => {
    await updatePreferences(change({ category: "approval", email: false }), ctx);
    expect(tx.notificationPreference.create).toHaveBeenCalledWith({ data: { tenantId: "tenant-a", userId: "user-1", type: null, category: "approval", email: false } });
  });

  it.each([
    ["a mandatory type's email", { type: "NT-06", email: false }],
    ["a mandatory type's in-app", { type: "NT-06", inApp: false }],
    ["a mandatory category", { category: "security", email: false }],
    ["the payroll category", { category: "payroll", inApp: false }],
    ["the policy category", { category: "policy", email: false }],
  ] as const)("switching off %s is a 400 with the reason, saves nothing, and leaves an audit row", async (_label, value) => {
    await expect(updatePreferences(change(value), ctx)).rejects.toThrow(
      expect.objectContaining({ status: 400, code: "VALIDATION_ERROR", message: MANDATORY_NOTIFICATION_REASON, field: "changes" }),
    );

    expect(tx.notificationPreference.create).not.toHaveBeenCalled();
    expect(tx.notificationPreference.update).not.toHaveBeenCalled();
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: "tenant-a",
        actorUserId: "user-1",
        action: "notification_preference.refused",
        recordType: "NotificationPreference",
        recordId: "type" in value ? value.type : value.category,
      }),
    );
  });

  it("switching a mandatory category ON is harmless and not an attempt", async () => {
    await updatePreferences(change({ type: "NT-06", email: true }), ctx);
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("one refused change in a batch refuses the whole batch before anything is saved", async () => {
    await expect(
      updatePreferences({ changes: [{ type: "NT-01", email: false }, { type: "NT-06", email: false }] } as UpdateNotificationPreferencesInput, ctx),
    ).rejects.toThrow(expect.objectContaining({ status: 400 }));
    expect(tx.notificationPreference.create).not.toHaveBeenCalled();
  });

  it("an unknown type is a 400", async () => {
    await expect(updatePreferences(change({ type: "NT-99", email: false }), ctx)).rejects.toThrow(expect.objectContaining({ status: 400, message: "There is no notification type NT-99" }));
  });

  it("a channel the type does not have is a 400 (NT-05 is email only)", async () => {
    await expect(updatePreferences(change({ type: "NT-05", inApp: true }), ctx)).rejects.toThrow(expect.objectContaining({ status: 400, message: "NT-05 is sent by email only" }));
  });

  it("two identical requests at once both succeed: the one that lost the creation race runs again and updates the row", async () => {
    const { Prisma } = await import("../../generated/prisma/client.js");
    tx.notificationPreference.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" }));
    tx.notificationPreference.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "p-1" });

    await updatePreferences(change({ type: "NT-01", email: false }), ctx);

    expect(tx.notificationPreference.update).toHaveBeenCalledWith({ where: { id: "p-1" }, data: { email: false } });
  });

  it("a second collision is a 409 to retry, not a loop and not a 500", async () => {
    const { Prisma } = await import("../../generated/prisma/client.js");
    tx.notificationPreference.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" }));

    await expect(updatePreferences(change({ type: "NT-01", email: false }), ctx)).rejects.toThrow(expect.objectContaining({ status: 409, code: "CONFLICT" }));
  });
});

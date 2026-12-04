import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, prismaMock, writeAuditMock, enqueueMock } = vi.hoisted(() => {
  const tx = { notificationDelivery: { updateMany: vi.fn(), findUnique: vi.fn(), findUniqueOrThrow: vi.fn() } };
  return {
    tx,
    prismaMock: { notificationDelivery: { findMany: vi.fn(), count: vi.fn() } },
    writeAuditMock: vi.fn(),
    enqueueMock: vi.fn(),
  };
});

vi.mock("../../lib/tenant-scope.js", () => ({
  tenantPrisma: prismaMock,
  tenantTransaction: (callback: (client: unknown) => unknown) => callback(tx),
}));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));
vi.mock("../../jobs/enqueue.js", () => ({ enqueue: enqueueMock }));

import { listDeliveries, retryDelivery } from "./delivery-service.js";

const row = (overrides: Record<string, unknown> = {}) => ({
  id: "d-1",
  tenantId: "tenant-a",
  notificationId: "n-1",
  channel: "email",
  status: "failed",
  attempts: 5,
  lastError: "Mailbox full",
  providerMessageId: null,
  sentAt: null,
  createdAt: new Date("2026-10-01T00:00:00Z"),
  updatedAt: new Date("2026-10-01T00:00:00Z"),
  notification: {
    id: "n-1",
    type: "NT-04",
    title: "Your leave request was rejected",
    userId: "u-asha",
    user: { email: "asha@example.com", name: null, employee: { name: "Asha Rao" } },
  },
  ...overrides,
});

const ctx = { tenantId: "tenant-a", actorUserId: "admin-1" };

beforeEach(() => {
  prismaMock.notificationDelivery.findMany.mockReset().mockResolvedValue([]);
  prismaMock.notificationDelivery.count.mockReset().mockResolvedValue(0);
  tx.notificationDelivery.updateMany.mockReset();
  tx.notificationDelivery.findUnique.mockReset();
  tx.notificationDelivery.findUniqueOrThrow.mockReset();
  writeAuditMock.mockReset();
  enqueueMock.mockReset();
});

describe("listDeliveries (NTF-005)", () => {
  it("pages newest first and filters by status", async () => {
    prismaMock.notificationDelivery.findMany.mockResolvedValue([row()]);
    prismaMock.notificationDelivery.count.mockResolvedValue(31);

    const result = await listDeliveries({ page: 2, status: "failed" });

    expect(prismaMock.notificationDelivery.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { status: "failed" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: 25, take: 25 }),
    );
    expect(prismaMock.notificationDelivery.count).toHaveBeenCalledWith({ where: { status: "failed" } });
    expect(result).toMatchObject({ total: 31, page: 2, pageSize: 25 });
  });

  it("shows the failure, the recipient's name and email, and what the email was about", async () => {
    prismaMock.notificationDelivery.findMany.mockResolvedValue([row()]);

    const { items } = await listDeliveries({ page: 1 });

    expect(items[0]).toEqual({
      id: "d-1",
      status: "failed",
      channel: "email",
      attempts: 5,
      lastError: "Mailbox full",
      providerMessageId: null,
      sentAt: null,
      createdAt: "2026-10-01T00:00:00.000Z",
      heldUntil: null,
      inDigest: false,
      notification: { id: "n-1", type: "NT-04", typeName: "Decision made", title: "Your leave request was rejected" },
      recipient: { userId: "u-asha", name: "Asha Rao", email: "asha@example.com" },
    });
  });

  it("has no filter without a status", async () => {
    await listDeliveries({ page: 1 });
    expect(prismaMock.notificationDelivery.findMany.mock.calls[0]![0].where).toEqual({});
  });
});

describe("retryDelivery", () => {
  it("flips a failed delivery to queued, enqueues a job with a fresh key, and audits it", async () => {
    tx.notificationDelivery.updateMany.mockResolvedValue({ count: 1 });
    tx.notificationDelivery.findUniqueOrThrow.mockResolvedValue(row({ status: "queued" }));

    const item = await retryDelivery("d-1", ctx);

    expect(tx.notificationDelivery.updateMany).toHaveBeenCalledWith({ where: { id: "d-1", status: "failed" }, data: { status: "queued", heldUntil: null, digestPending: false } });
    expect(enqueueMock).toHaveBeenCalledWith(tx, {
      type: "notification.email",
      tenantId: "tenant-a",
      payload: { deliveryId: "d-1" },
      idempotencyKey: expect.stringMatching(/^notification-email:d-1:retry-/),
    });
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ action: "notification_delivery.retry", recordType: "NotificationDelivery", recordId: "d-1", diff: { status: { from: "failed", to: "queued" } } }),
    );
    expect(item.status).toBe("queued");
  });

  it("each retry uses its own key, so a second round is not swallowed as a duplicate", async () => {
    tx.notificationDelivery.updateMany.mockResolvedValue({ count: 1 });
    tx.notificationDelivery.findUniqueOrThrow.mockResolvedValue(row({ status: "queued" }));

    await retryDelivery("d-1", ctx);
    await retryDelivery("d-1", ctx);

    expect(enqueueMock.mock.calls[0]![1].idempotencyKey).not.toBe(enqueueMock.mock.calls[1]![1].idempotencyKey);
  });

  it.each(["sent", "dead", "queued"])("a %s delivery cannot be retried: 409, nothing enqueued or audited", async (status) => {
    tx.notificationDelivery.updateMany.mockResolvedValue({ count: 0 });
    tx.notificationDelivery.findUnique.mockResolvedValue({ status });

    await expect(retryDelivery("d-1", ctx)).rejects.toThrow(expect.objectContaining({ status: 409, code: "CONFLICT", message: expect.stringContaining(status) }));

    expect(enqueueMock).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("a delivery that is not in this tenant is a 404", async () => {
    tx.notificationDelivery.updateMany.mockResolvedValue({ count: 0 });
    tx.notificationDelivery.findUnique.mockResolvedValue(null);

    await expect(retryDelivery("someone-elses", ctx)).rejects.toThrow(expect.objectContaining({ status: 404, code: "NOT_FOUND" }));
  });
});

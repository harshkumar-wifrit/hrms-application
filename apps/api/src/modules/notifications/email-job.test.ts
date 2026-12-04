import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN = "https://app.example.com";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
});

const { tx, writeAuditMock, notifyMock, adminsMock } = vi.hoisted(() => ({
  tx: {
    notificationDelivery: { findUnique: vi.fn(), updateMany: vi.fn() },
    notificationTemplateOverride: { findMany: vi.fn() },
    passwordResetToken: { findUnique: vi.fn() },
  },
  writeAuditMock: vi.fn(),
  notifyMock: vi.fn(),
  adminsMock: vi.fn(),
}));

vi.mock("../../lib/tenant-scope.js", () => ({ tenantTransaction: (callback: (client: unknown) => unknown) => callback(tx) }));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock, SYSTEM_ACTOR: "system" }));
vi.mock("../../lib/notify/notify.js", () => ({ notify: notifyMock, resolveUsersWithPermission: adminsMock }));

import { PermanentEmailError, type EmailProvider } from "../../lib/notify/email-provider.js";
import { linkTokenFor } from "../../lib/auth/auth-links.js";
import { deliverEmail } from "./email-job.js";

type DeliveryState = {
  id?: string;
  status?: string;
  type?: string;
  data?: Record<string, unknown> | null;
  link?: string | null;
  user?: { email: string; status: string } | null;
  userId?: string;
};

const delivery = (state: DeliveryState = {}) => ({
  id: state.id ?? "d-1",
  tenantId: "tenant-a",
  status: state.status ?? "queued",
  notification: {
    id: "n-1",
    userId: state.userId ?? "u-asha",
    type: state.type ?? "NT-04",
    data: state.data === undefined ? { requestType: "leave", decision: "rejected", decidedBy: "Ravi", reason: "Overlaps the audit" } : state.data,
    link: state.link === undefined ? "/ess" : state.link,
    user: state.user === undefined ? { email: "asha@example.com", status: "active" } : state.user,
  },
});

const provider = (impl: EmailProvider["send"]): EmailProvider & { send: ReturnType<typeof vi.fn> } => ({ name: "fake", send: vi.fn(impl) });
const works = () => provider(async () => ({ providerMessageId: "msg-1" }));
const failsWith = (error: Error) =>
  provider(async () => {
    throw error;
  });

const first = { attempt: 1, maxAttempts: 5 };
const last = { attempt: 5, maxAttempts: 5 };

const updateCalls = () => tx.notificationDelivery.updateMany.mock.calls.map((call) => call[0] as { where: unknown; data: Record<string, unknown> });

beforeEach(() => {
  tx.notificationDelivery.findUnique.mockReset();
  tx.notificationDelivery.updateMany.mockReset().mockResolvedValue({ count: 1 });
  tx.notificationTemplateOverride.findMany.mockReset().mockResolvedValue([]);
  tx.passwordResetToken.findUnique.mockReset().mockResolvedValue(null);
  writeAuditMock.mockReset();
  notifyMock.mockReset();
  adminsMock.mockReset().mockResolvedValue(["admin-1", "admin-2"]);
});

describe("deliverEmail: sending (NTF-005)", () => {
  it("sends the rendered email with a portal link, then records the provider id and the time", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery());
    const fake = works();

    expect(await deliverEmail("d-1", first, fake)).toBe("sent");

    expect(fake.send).toHaveBeenCalledTimes(1);
    const message = fake.send.mock.calls[0]![0] as { to: string; subject: string; text: string };
    expect(message.to).toBe("asha@example.com");
    expect(message.subject).toBe("Your leave request was rejected");
    expect(message.text).toContain("Reason: Overlaps the audit");
    expect(message.text.endsWith("Open in the portal: https://app.example.com/ess")).toBe(true);

    expect(updateCalls()).toEqual([
      {
        where: { id: "d-1", status: { in: ["queued", "failed"] } },
        data: { status: "sent", lastError: null, providerMessageId: "msg-1", sentAt: expect.any(Date), attempts: { increment: 1 } },
      },
    ]);
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("falls back to the inbox link when the notice has none", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery({ link: null }));
    const fake = works();
    await deliverEmail("d-1", first, fake);
    expect((fake.send.mock.calls[0]![0] as { text: string }).text.endsWith("https://app.example.com/notifications")).toBe(true);
  });

  it("uses the tenant's email override", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery());
    tx.notificationTemplateOverride.findMany.mockResolvedValue([{ channel: "email", subject: "Custom {{decision}}", body: "Custom body for {{requestType}}" }]);
    const fake = works();

    await deliverEmail("d-1", first, fake);

    const message = fake.send.mock.calls[0]![0] as { subject: string; text: string };
    expect(message.subject).toBe("Custom rejected");
    expect(message.text).toContain("Custom body for leave");
  });

  it("never sends a delivery that is already sent or dead, or that is not in this tenant", async () => {
    const fake = works();
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery({ status: "sent" }));
    expect(await deliverEmail("d-1", first, fake)).toBe("skipped");
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery({ status: "dead" }));
    expect(await deliverEmail("d-1", first, fake)).toBe("skipped");
    tx.notificationDelivery.findUnique.mockResolvedValue(null);
    expect(await deliverEmail("d-1", first, fake)).toBe("skipped");

    expect(fake.send).not.toHaveBeenCalled();
    expect(tx.notificationDelivery.updateMany).not.toHaveBeenCalled();
  });

  it("sends a delivery whose status is failed (a replay of its dead job)", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery({ status: "failed" }));
    expect(await deliverEmail("d-1", first, works())).toBe("sent");
  });
});

describe("deliverEmail: a recipient who can no longer receive it", () => {
  it("a disabled recipient is marked dead without sending, and the admins are not alarmed", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery({ user: { email: "asha@example.com", status: "disabled" } }));
    const fake = works();

    expect(await deliverEmail("d-1", first, fake)).toBe("dead");

    expect(fake.send).not.toHaveBeenCalled();
    expect(updateCalls()[0]!.data).toMatchObject({ status: "dead", lastError: "The recipient's account is disabled" });
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("a type that no longer exists is dead, and the admins hear about it", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery({ type: "NT-99" }));
    expect(await deliverEmail("d-1", first, works())).toBe("dead");
    expect(notifyMock).toHaveBeenCalledTimes(1);
  });
});

describe("deliverEmail: when the provider fails", () => {
  it("an early failure keeps the delivery queued with the error and its attempt counted, and lets the queue retry (throws)", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery());

    await expect(deliverEmail("d-1", first, failsWith(new Error("Connection timeout")))).rejects.toThrow("Connection timeout");

    expect(updateCalls()).toEqual([
      { where: { id: "d-1", status: { in: ["queued", "failed"] } }, data: { status: "queued", lastError: "Connection timeout", attempts: { increment: 1 } } },
    ]);
    expect(writeAuditMock).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("the last attempt marks it failed, audits it, and raises NT-24 to every admin with an error summary and a link to the log", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery());

    await expect(deliverEmail("d-1", last, failsWith(new Error("Mailbox full")))).rejects.toThrow("Mailbox full");

    expect(updateCalls()[0]!.data).toMatchObject({ status: "failed", lastError: "Mailbox full" });
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: "tenant-a",
        actorUserId: "system",
        action: "notification_delivery.failed",
        recordType: "NotificationDelivery",
        recordId: "d-1",
        diff: { status: { from: "queued", to: "failed" }, lastError: { from: null, to: "Mailbox full" } },
      }),
    );
    expect(adminsMock).toHaveBeenCalledWith(tx, "settings:manage");
    expect(notifyMock).toHaveBeenCalledWith(tx, {
      tenantId: "tenant-a",
      type: "NT-24",
      recipients: ["admin-1", "admin-2"],
      data: { source: "Email delivery", errorSummary: "Mailbox full" },
      link: "/settings?tab=delivery-log",
    });
  });

  it("a permanent failure (the address does not exist) ends as dead without retrying — returns, raises NT-24", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery());

    expect(await deliverEmail("d-1", first, failsWith(new PermanentEmailError("550 No such user")))).toBe("dead");

    expect(updateCalls()[0]!.data).toMatchObject({ status: "dead", lastError: "550 No such user" });
    expect(notifyMock).toHaveBeenCalledTimes(1);
  });

  it("a failed NT-24 email does not raise another NT-24 (it would never end)", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery({ type: "NT-24", data: { source: "Email delivery", errorSummary: "x" } }));

    await expect(deliverEmail("d-1", last, failsWith(new Error("Mailbox full")))).rejects.toThrow();

    expect(updateCalls()[0]!.data).toMatchObject({ status: "failed" });
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("a delivery that was sent in the meantime is not marked failed, and nobody is alarmed", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery());
    tx.notificationDelivery.updateMany.mockResolvedValue({ count: 0 });

    await expect(deliverEmail("d-1", last, failsWith(new Error("late")))).rejects.toThrow();

    expect(writeAuditMock).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("keeps the error summary short and free of connection strings", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(delivery());
    const error = new Error(`connect failed to smtp://user:secret@mail.example.com ${"x".repeat(600)}`);

    await expect(deliverEmail("d-1", first, failsWith(error))).rejects.toThrow();

    const lastError = String(updateCalls()[0]!.data.lastError);
    expect(lastError.length).toBeLessThanOrEqual(300);
    expect(lastError).not.toContain("secret");
  });
});

describe("deliverEmail: one-time links in NT-05 (PLT-008)", () => {
  const nt05 = (data: Record<string, unknown> = { userName: "Asha", event: "A password reset was requested for your account", expiresIn: "1 hour", linkId: "link-1" }) =>
    delivery({ type: "NT-05", data, link: null });
  const openLink = (overrides: Record<string, unknown> = {}) => ({
    id: "link-1",
    userId: "u-asha",
    purpose: "reset",
    usedAt: null,
    expiresAt: new Date(Date.now() + 60 * 60_000),
    ...overrides,
  });

  it("builds the reset URL from the row id when the email is composed, so the token is in the message and nowhere stored", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(nt05());
    tx.passwordResetToken.findUnique.mockResolvedValue(openLink());
    const fake = works();

    expect(await deliverEmail("d-1", first, fake)).toBe("sent");

    const token = await linkTokenFor("link-1");
    const message = fake.send.mock.calls[0]![0] as { text: string };
    expect(message.text.endsWith(`Open in the portal: https://app.example.com/reset-password?token=${token}`)).toBe(true);
    // The notice that was stored carries the row's id only — the token is not in the data the job read.
    expect(JSON.stringify(nt05().notification.data)).not.toContain(token);
  });

  it("sends an invite to the accept-invite page", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(nt05());
    tx.passwordResetToken.findUnique.mockResolvedValue(openLink({ purpose: "invite" }));
    const fake = works();

    await deliverEmail("d-1", first, fake);

    expect((fake.send.mock.calls[0]![0] as { text: string }).text).toContain("https://app.example.com/accept-invite?token=");
  });

  it.each([
    ["was already used", { usedAt: new Date() }],
    ["has expired (or was replaced by a newer link)", { expiresAt: new Date(Date.now() - 1000) }],
    ["belongs to someone else", { userId: "u-other" }],
  ])("does not send a link that %s, and does not alarm the admins", async (_label, overrides) => {
    tx.notificationDelivery.findUnique.mockResolvedValue(nt05());
    tx.passwordResetToken.findUnique.mockResolvedValue(openLink(overrides));
    const fake = works();

    expect(await deliverEmail("d-1", first, fake)).toBe("dead");

    expect(fake.send).not.toHaveBeenCalled();
    expect(notifyMock).not.toHaveBeenCalled();
  });

  it("does not send when the link row is gone", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(nt05());
    const fake = works();
    expect(await deliverEmail("d-1", first, fake)).toBe("dead");
    expect(fake.send).not.toHaveBeenCalled();
  });

  it("sends a notice without a link (locked, password changed) exactly as before, to the inbox page", async () => {
    tx.notificationDelivery.findUnique.mockResolvedValue(nt05({ userName: "Asha", event: "Your password was changed" }));
    const fake = works();

    await deliverEmail("d-1", first, fake);

    expect(tx.passwordResetToken.findUnique).not.toHaveBeenCalled();
    expect((fake.send.mock.calls[0]![0] as { text: string }).text).toContain("Your password was changed");
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, prismaMock, writeAuditMock } = vi.hoisted(() => {
  const tx = { notificationTemplateOverride: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), deleteMany: vi.fn() } };
  return { tx, prismaMock: { notificationTemplateOverride: { findMany: vi.fn() } }, writeAuditMock: vi.fn() };
});

vi.mock("../../lib/tenant-scope.js", () => ({
  tenantPrisma: prismaMock,
  tenantTransaction: (callback: (client: unknown) => unknown) => callback(tx),
}));
vi.mock("../../lib/audit.js", () => ({ writeAudit: writeAuditMock }));

import { assertTemplateAllowed, listTemplates, resetTemplate, saveTemplate } from "./template-service.js";
import { TEMPLATE_TYPES, getNotificationType, renderText } from "../../lib/notify/notification-types.js";

const ctx = { tenantId: "tenant-a", actorUserId: "admin-1" };
const nt04 = getNotificationType("NT-04")!;
const defaults = nt04.templates.email!;

beforeEach(() => {
  prismaMock.notificationTemplateOverride.findMany.mockReset().mockResolvedValue([]);
  tx.notificationTemplateOverride.findFirst.mockReset().mockResolvedValue(null);
  tx.notificationTemplateOverride.create.mockReset();
  tx.notificationTemplateOverride.update.mockReset();
  tx.notificationTemplateOverride.deleteMany.mockReset().mockResolvedValue({ count: 1 });
  writeAuditMock.mockReset();
});

describe("listTemplates", () => {
  it("lists every registered template and supported channel, with defaults unless overridden", async () => {
    prismaMock.notificationTemplateOverride.findMany.mockResolvedValue([{ type: "NT-04", channel: "email", subject: "Mine", body: "My body {{decision}}" }]);

    const { items } = await listTemplates();

    expect(items).toHaveLength(TEMPLATE_TYPES.reduce((count, definition) => count + definition.channels.length, 0));
    for (const definition of TEMPLATE_TYPES) {
      for (const channel of definition.channels) {
        const item = items.find((candidate) => candidate.type === definition.type && candidate.channel === channel);
        expect(item).toMatchObject({ variables: definition.variables, sampleData: definition.sampleData });
        expect(item?.subject).toBeTruthy();
        expect(item?.body).toBeTruthy();
        expect(renderText(definition, { subject: item!.subject, body: item!.body }, item!.sampleData).subject).toBeTruthy();
      }
    }
    expect(items.at(-1)).toMatchObject({ type: "DIGEST", channel: "email", deliveryPriority: "normal", isOverridden: false });
    expect(items.find((item) => item.type === "NT-05" && item.channel === "in_app")).toBeUndefined();
    expect(items.find((item) => item.type === "NT-04" && item.channel === "email")).toMatchObject({
      subject: "Mine",
      body: "My body {{decision}}",
      defaultSubject: defaults.subject,
      isOverridden: true,
      variables: ["requestType", "decision", "decidedBy", "reason"],
    });
    expect(items.find((item) => item.type === "NT-04" && item.channel === "in_app")).toMatchObject({ isOverridden: false });
  });
});

describe("assertTemplateAllowed: the whitelist (NTF-001)", () => {
  it("accepts text using only the type's variables", () => {
    expect(() => assertTemplateAllowed(nt04, { subject: "{{requestType}} {{decision}}", body: "{{decidedBy}}{{#reason}} {{reason}}{{/reason}}" })).not.toThrow();
  });

  it.each(["salary", "amount", "bank", "requesterName"])("rejects {{%s}} in the body with a 400 on the body field naming what is allowed", (name) => {
    expect(() => assertTemplateAllowed(nt04, { subject: "Fine", body: `Your {{${name}}}` })).toThrow(
      expect.objectContaining({ status: 400, field: "body", message: expect.stringContaining(`{{${name}}} is not available for NT-04. You can use: {{requestType}}`) }),
    );
  });

  it("rejects a disallowed variable in the subject on the subject field", () => {
    expect(() => assertTemplateAllowed(nt04, { subject: "{{salary}}", body: "Fine" })).toThrow(expect.objectContaining({ field: "subject" }));
  });

  it("rejects a section that is opened and not closed", () => {
    expect(() => assertTemplateAllowed(nt04, { subject: "Fine", body: "{{#reason}} never closed" })).toThrow(expect.objectContaining({ field: "body", message: expect.stringContaining("not closed") }));
  });
});

describe("saveTemplate", () => {
  it("stores a new override and writes one audit row with the changed fields", async () => {
    tx.notificationTemplateOverride.create.mockResolvedValue({ type: "NT-04", channel: "email", subject: "New subject", body: "New body {{decision}}" });

    const item = await saveTemplate("NT-04", "email", { subject: "New subject", body: "New body {{decision}}" }, ctx);

    expect(tx.notificationTemplateOverride.create).toHaveBeenCalledWith({
      data: { tenantId: "tenant-a", type: "NT-04", channel: "email", subject: "New subject", body: "New body {{decision}}", updatedBy: "admin-1" },
    });
    expect(item).toMatchObject({ subject: "New subject", isOverridden: true });
    expect(writeAuditMock).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "notification_template.update",
        recordType: "NotificationTemplateOverride",
        recordId: "NT-04:email",
        diff: { subject: { from: defaults.subject, to: "New subject" }, body: { from: defaults.body, to: "New body {{decision}}" } },
      }),
    );
  });

  it("updates an existing override and records only what changed", async () => {
    tx.notificationTemplateOverride.findFirst.mockResolvedValue({ id: "o-1", type: "NT-04", channel: "email", subject: "Old", body: "Same {{decision}}" });
    tx.notificationTemplateOverride.update.mockResolvedValue({ type: "NT-04", channel: "email", subject: "New", body: "Same {{decision}}" });

    await saveTemplate("NT-04", "email", { subject: "New", body: "Same {{decision}}" }, ctx);

    expect(tx.notificationTemplateOverride.update).toHaveBeenCalledWith({ where: { id: "o-1" }, data: { subject: "New", body: "Same {{decision}}", updatedBy: "admin-1" } });
    expect(writeAuditMock.mock.calls[0]![1].diff).toEqual({ subject: { from: "Old", to: "New" } });
  });

  it("saving the same text again, or the default text, writes and audits nothing", async () => {
    tx.notificationTemplateOverride.findFirst.mockResolvedValue({ id: "o-1", type: "NT-04", channel: "email", subject: "Same", body: "Same {{decision}}" });
    await saveTemplate("NT-04", "email", { subject: "Same", body: "Same {{decision}}" }, ctx);

    tx.notificationTemplateOverride.findFirst.mockResolvedValue(null);
    await saveTemplate("NT-04", "email", { subject: defaults.subject, body: defaults.body }, ctx);

    expect(tx.notificationTemplateOverride.create).not.toHaveBeenCalled();
    expect(tx.notificationTemplateOverride.update).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
  });

  it("two saves of a template with no override yet both succeed: the one that lost the creation race runs again and updates", async () => {
    const { Prisma } = await import("../../generated/prisma/client.js");
    tx.notificationTemplateOverride.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" }));
    tx.notificationTemplateOverride.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "o-1", subject: "Other", body: "Other body {{decision}}" });
    tx.notificationTemplateOverride.update.mockResolvedValue({ type: "NT-04", channel: "email", subject: "Mine", body: "My body {{decision}}" });

    const item = await saveTemplate("NT-04", "email", { subject: "Mine", body: "My body {{decision}}" }, ctx);

    expect(item).toMatchObject({ subject: "Mine", isOverridden: true });
    expect(tx.notificationTemplateOverride.update).toHaveBeenCalledTimes(1);
  });

  it("a second collision is a 409 to retry, not a loop and not a 500", async () => {
    const { Prisma } = await import("../../generated/prisma/client.js");
    tx.notificationTemplateOverride.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" }));

    await expect(saveTemplate("NT-04", "email", { subject: "Mine", body: "My body {{decision}}" }, ctx)).rejects.toThrow(expect.objectContaining({ status: 409 }));
  });

  it("refuses a non-whitelisted variable before touching the database", async () => {
    await expect(saveTemplate("NT-04", "email", { subject: "Hi", body: "You earn {{salary}}" }, ctx)).rejects.toThrow(expect.objectContaining({ status: 400, field: "body" }));
    expect(tx.notificationTemplateOverride.findFirst).not.toHaveBeenCalled();
  });

  it("an unknown type, or a channel the type does not have, is a 404", async () => {
    await expect(saveTemplate("NT-99", "email", { subject: "a", body: "b" }, ctx)).rejects.toThrow(expect.objectContaining({ status: 404 }));
    await expect(saveTemplate("NT-05", "in_app", { subject: "a", body: "b" }, ctx)).rejects.toThrow(expect.objectContaining({ status: 404 }));
    await expect(saveTemplate("NT-04", "sms", { subject: "a", body: "b" }, ctx)).rejects.toThrow(expect.objectContaining({ status: 404 }));
  });
});

describe("resetTemplate", () => {
  it("removes the override, audits it, and returns the default", async () => {
    tx.notificationTemplateOverride.findFirst.mockResolvedValue({ id: "o-1", subject: "Mine", body: "My body" });

    const item = await resetTemplate("NT-04", "email", ctx);

    expect(tx.notificationTemplateOverride.deleteMany).toHaveBeenCalledWith({ where: { id: "o-1" } });
    expect(item).toMatchObject({ subject: defaults.subject, isOverridden: false });
    expect(writeAuditMock).toHaveBeenCalledWith(tx, expect.objectContaining({ action: "notification_template.reset", recordId: "NT-04:email" }));
  });

  it("resetting what was never overridden changes and records nothing", async () => {
    const item = await resetTemplate("NT-04", "email", ctx);
    expect(tx.notificationTemplateOverride.deleteMany).not.toHaveBeenCalled();
    expect(writeAuditMock).not.toHaveBeenCalled();
    expect(item.isOverridden).toBe(false);
  });

  it("a reset that lost the race to another reset removes nothing and records nothing", async () => {
    tx.notificationTemplateOverride.findFirst.mockResolvedValue({ id: "o-1", subject: "Mine", body: "My body" });
    tx.notificationTemplateOverride.deleteMany.mockResolvedValue({ count: 0 });

    const item = await resetTemplate("NT-04", "email", ctx);

    expect(writeAuditMock).not.toHaveBeenCalled();
    expect(item.isOverridden).toBe(false);
  });
});

describe("spec 45: the editor's rules", () => {
  it("refuses HTML tags and script links in a template (plain text only), naming the field", () => {
    const nt04 = getNotificationType("NT-04")!;
    for (const body of ["<script>alert(1)</script>{{decision}}", "<b>{{decision}}</b>", '<a href="x">here</a>', "javascript:alert(1)"]) {
      expect(() => assertTemplateAllowed(nt04, { subject: "Ok", body }), body).toThrow(expect.objectContaining({ status: 400, field: "body" }));
    }
    expect(() => assertTemplateAllowed(nt04, { subject: "<img src=x onerror=alert(1)>", body: "Fine" })).toThrow(expect.objectContaining({ field: "subject" }));
  });

  it("allows ordinary punctuation that is not markup", () => {
    expect(() => assertTemplateAllowed(getNotificationType("NT-04")!, { subject: "Leave < 2 days > fine", body: "Reason -> {{reason}}" })).not.toThrow();
  });

  it("refuses a sensitive or unknown variable, naming it (spec 45 test 5)", () => {
    const nt04 = getNotificationType("NT-04")!;
    expect(() => assertTemplateAllowed(nt04, { subject: "Ok", body: "Your {{netSalary}}" })).toThrow(/\{\{netSalary\}\} is not available for NT-04/);
    expect(() => assertTemplateAllowed(nt04, { subject: "{{bankAccount}}", body: "Ok" })).toThrow(/\{\{bankAccount\}\}/);
  });

  it("lists the item fields the editor needs: category, priority, channels and a sample per variable", async () => {
    prismaMock.notificationTemplateOverride.findMany.mockResolvedValue([]);
    const { items } = await listTemplates();
    const nt12 = items.find((item) => item.type === "NT-12" && item.channel === "email")!;
    expect(nt12).toMatchObject({ category: "general", deliveryPriority: "low", immediate: false, channels: ["in_app", "email"] });
    expect(Object.keys(nt12.sampleData).sort()).toEqual([...nt12.variables].sort());
  });
});

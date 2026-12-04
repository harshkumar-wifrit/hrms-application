import { beforeEach, describe, expect, it, vi } from "vitest";

const { tx, prismaMock } = vi.hoisted(() => {
  const tx = { notification: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() } };
  return {
    tx,
    prismaMock: { notification: { findMany: vi.fn(), count: vi.fn() } },
  };
});

vi.mock("../../lib/tenant-scope.js", () => ({
  tenantPrisma: prismaMock,
  tenantTransaction: (callback: (client: unknown) => unknown) => callback(tx),
}));

import { countUnread, decodeCursor, encodeCursor, listNotifications, markAllRead, markRead } from "./inbox-service.js";

const row = (id: string, createdAt: string, readAt: string | null = null) => ({
  id,
  type: "NT-01",
  category: "approval" as const,
  title: `Title ${id}`,
  body: "Body",
  link: "/ess",
  readAt: readAt ? new Date(readAt) : null,
  createdAt: new Date(createdAt),
});

const query = (overrides: Record<string, unknown> = {}) => ({ limit: 2, ...overrides }) as Parameters<typeof listNotifications>[1];

beforeEach(() => {
  prismaMock.notification.findMany.mockReset();
  prismaMock.notification.count.mockReset();
  tx.notification.findFirst.mockReset();
  tx.notification.update.mockReset();
  tx.notification.updateMany.mockReset();
});

describe("cursor", () => {
  it("round-trips a row's time and id", () => {
    const cursor = encodeCursor({ id: "abc", createdAt: new Date("2026-10-01T05:00:00.123Z") });
    expect(decodeCursor(cursor)).toEqual({ id: "abc", createdAt: new Date("2026-10-01T05:00:00.123Z") });
  });

  it.each(["", "not-base64-at-all!!", Buffer.from("no-separator").toString("base64url"), Buffer.from("abc|id").toString("base64url"), Buffer.from("1|").toString("base64url")])(
    "rejects a cursor that is not ours (%s) with a 400 on the cursor field",
    (cursor) => {
      expect(() => decodeCursor(cursor)).toThrow(expect.objectContaining({ status: 400, field: "cursor" }));
    },
  );
});

describe("listNotifications", () => {
  it("is always the caller's own inbox rows, newest first, one extra row to learn about the next page", async () => {
    prismaMock.notification.findMany.mockResolvedValue([]);

    await listNotifications("user-1", query());

    expect(prismaMock.notification.findMany).toHaveBeenCalledWith({
      where: { userId: "user-1", inApp: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 3,
      select: expect.any(Object),
    });
  });

  it("returns a cursor for the next page only when there is one", async () => {
    prismaMock.notification.findMany.mockResolvedValue([row("c", "2026-10-03T00:00:00Z"), row("b", "2026-10-02T00:00:00Z"), row("a", "2026-10-01T00:00:00Z")]);
    const page = await listNotifications("user-1", query());

    expect(page.items.map((item) => item.id)).toEqual(["c", "b"]);
    expect(decodeCursor(page.nextCursor!)).toEqual({ id: "b", createdAt: new Date("2026-10-02T00:00:00Z") });

    prismaMock.notification.findMany.mockResolvedValue([row("a", "2026-10-01T00:00:00Z")]);
    expect((await listNotifications("user-1", query())).nextCursor).toBeNull();
  });

  it("continues after the cursor with a keyset condition, so rows with the same timestamp are not skipped or repeated", async () => {
    prismaMock.notification.findMany.mockResolvedValue([]);
    const cursor = encodeCursor({ id: "m", createdAt: new Date("2026-10-02T00:00:00Z") });

    await listNotifications("user-1", query({ cursor }));

    expect(prismaMock.notification.findMany.mock.calls[0]![0].where).toEqual({
      userId: "user-1",
      inApp: true,
      OR: [{ createdAt: { lt: new Date("2026-10-02T00:00:00Z") } }, { createdAt: new Date("2026-10-02T00:00:00Z"), id: { lt: "m" } }],
    });
  });

  it("filters to unread, read and a category", async () => {
    prismaMock.notification.findMany.mockResolvedValue([]);

    await listNotifications("user-1", query({ unread: true, category: "approval" }));
    expect(prismaMock.notification.findMany.mock.calls[0]![0].where).toEqual({ userId: "user-1", inApp: true, readAt: null, category: "approval" });

    await listNotifications("user-1", query({ unread: false }));
    expect(prismaMock.notification.findMany.mock.calls[1]![0].where).toEqual({ userId: "user-1", inApp: true, readAt: { not: null } });
  });

  it("shows the rendered text and times as ISO strings, and never the stored data", async () => {
    prismaMock.notification.findMany.mockResolvedValue([row("a", "2026-10-01T00:00:00Z", "2026-10-01T01:00:00Z")]);

    const { items } = await listNotifications("user-1", query());

    expect(items[0]).toEqual({
      id: "a",
      type: "NT-01",
      category: "approval",
      title: "Title a",
      body: "Body",
      link: "/ess",
      readAt: "2026-10-01T01:00:00.000Z",
      createdAt: "2026-10-01T00:00:00.000Z",
    });
  });
});

describe("unread count", () => {
  it("counts the caller's own unread inbox rows", async () => {
    prismaMock.notification.count.mockResolvedValue(4);
    expect(await countUnread("user-1")).toBe(4);
    expect(prismaMock.notification.count).toHaveBeenCalledWith({ where: { userId: "user-1", inApp: true, readAt: null } });
  });
});

describe("markRead", () => {
  it("marks an unread notice read", async () => {
    tx.notification.findFirst.mockResolvedValue(row("a", "2026-10-01T00:00:00Z"));
    tx.notification.update.mockResolvedValue(row("a", "2026-10-01T00:00:00Z", "2026-10-02T00:00:00Z"));

    const item = await markRead("user-1", "a");

    expect(tx.notification.findFirst).toHaveBeenCalledWith({ where: { id: "a", userId: "user-1", inApp: true }, select: expect.any(Object) });
    expect(tx.notification.update).toHaveBeenCalledWith({ where: { id: "a" }, data: { readAt: expect.any(Date) }, select: expect.any(Object) });
    expect(item.readAt).toBe("2026-10-02T00:00:00.000Z");
  });

  it("reading again keeps the first time and writes nothing", async () => {
    tx.notification.findFirst.mockResolvedValue(row("a", "2026-10-01T00:00:00Z", "2026-10-01T09:00:00Z"));

    const item = await markRead("user-1", "a");

    expect(item.readAt).toBe("2026-10-01T09:00:00.000Z");
    expect(tx.notification.update).not.toHaveBeenCalled();
  });

  it("another user's notification, another tenant's, or none at all is the same 404", async () => {
    tx.notification.findFirst.mockResolvedValue(null);
    await expect(markRead("user-1", "not-mine")).rejects.toThrow(expect.objectContaining({ status: 404, code: "NOT_FOUND" }));
    expect(tx.notification.update).not.toHaveBeenCalled();
  });
});

describe("markAllRead", () => {
  it("marks only the caller's own unread rows and says how many", async () => {
    tx.notification.updateMany.mockResolvedValue({ count: 3 });

    expect(await markAllRead("user-1")).toBe(3);
    expect(tx.notification.updateMany).toHaveBeenCalledWith({ where: { userId: "user-1", inApp: true, readAt: null }, data: { readAt: expect.any(Date) } });
  });
});

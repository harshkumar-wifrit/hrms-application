// The signed-in user's own inbox (spec 30). Every query names the caller's user id from the verified session —
// there is no way to ask for someone else's notifications, and another user's id looks exactly like a missing one.
import type { NotificationCategory, NotificationItem, NotificationListQuery, NotificationListResponse } from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";

type NotificationRow = {
  id: string;
  type: string;
  category: NotificationCategory;
  title: string;
  body: string;
  link: string | null;
  readAt: Date | null;
  createdAt: Date;
};

const SELECT = { id: true, type: true, category: true, title: true, body: true, link: true, readAt: true, createdAt: true } as const;

export const toNotificationItem = (row: NotificationRow): NotificationItem => ({
  id: row.id,
  type: row.type,
  category: row.category,
  title: row.title,
  body: row.body,
  link: row.link,
  readAt: row.readAt ? row.readAt.toISOString() : null,
  createdAt: row.createdAt.toISOString(),
});

// An opaque cursor: the last row's time and id, so a page boundary survives rows arriving while the user scrolls.
export const encodeCursor = (row: Pick<NotificationRow, "id" | "createdAt">): string =>
  Buffer.from(`${row.createdAt.getTime()}|${row.id}`, "utf8").toString("base64url");

export const decodeCursor = (cursor: string): { createdAt: Date; id: string } => {
  const [time, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const millis = Number(time);
  if (!id || !time || !Number.isInteger(millis) || Number.isNaN(new Date(millis).getTime())) {
    throw new AppError(400, "VALIDATION_ERROR", "That page of notifications is no longer available — reload the list", "cursor");
  }
  return { createdAt: new Date(millis), id };
};

/** What the inbox shows: this user's, and only those meant for the inbox (an email-only notice is not in it). */
const inboxWhere = (userId: string): Prisma.NotificationWhereInput => ({ userId, inApp: true });

export const listNotifications = async (userId: string, query: NotificationListQuery): Promise<NotificationListResponse> => {
  const where: Prisma.NotificationWhereInput = { ...inboxWhere(userId) };
  if (query.unread === true) where.readAt = null;
  if (query.unread === false) where.readAt = { not: null };
  if (query.category) where.category = query.category;

  if (query.cursor) {
    const { createdAt, id } = decodeCursor(query.cursor);
    where.OR = [{ createdAt: { lt: createdAt } }, { createdAt, id: { lt: id } }];
  }

  // One extra row says whether another page exists.
  const rows = await tenantPrisma.notification.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
    select: SELECT,
  });
  const page = rows.slice(0, query.limit);
  return {
    items: page.map(toNotificationItem),
    nextCursor: rows.length > query.limit ? encodeCursor(page[page.length - 1]!) : null,
  };
};

export const countUnread = async (userId: string): Promise<number> =>
  tenantPrisma.notification.count({ where: { ...inboxWhere(userId), readAt: null } });

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Notification not found");

/** Marks one as read. Reading twice changes nothing (the first time stays); someone else's id is a 404. */
export const markRead = async (userId: string, notificationId: string): Promise<NotificationItem> =>
  tenantTransaction(async (tx) => {
    const current = await tx.notification.findFirst({ where: { id: notificationId, ...inboxWhere(userId) }, select: SELECT });
    if (!current) throw notFound();
    if (current.readAt) return toNotificationItem(current);

    const updated = await tx.notification.update({ where: { id: notificationId }, data: { readAt: new Date() }, select: SELECT });
    return toNotificationItem(updated);
  });

export const markAllRead = async (userId: string): Promise<number> =>
  tenantTransaction(async (tx) => {
    const result = await tx.notification.updateMany({
      where: { ...inboxWhere(userId), readAt: null },
      data: { readAt: new Date() },
    });
    return result.count;
  });

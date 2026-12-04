// The delivery log (spec 30, NTF-005): every email the system tried to send for a tenant, its status, how many
// attempts it took and why it failed, with a retry for a failed one. Tenant admins only (`settings:manage`,
// enforced at the route); the rows come through the tenant client, so another tenant's deliveries are not there.
import { randomUUID } from "node:crypto";
import {
  DELIVERY_LOG_PAGE_SIZE,
  type DeliveryLogQuery,
  type DeliveryLogResponse,
  type DeliveryStatus,
  type NotificationChannel,
  type NotificationDeliveryItem,
} from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { writeAudit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { getNotificationType } from "../../lib/notify/notification-types.js";
import { EMAIL_JOB_TYPE, emailJobKey } from "../../lib/notify/notify.js";
import { enqueue } from "../../jobs/enqueue.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { displayName } from "../settings/user-service.js";

const INCLUDE = {
  notification: {
    select: {
      id: true,
      type: true,
      title: true,
      userId: true,
      user: { select: { email: true, name: true, employee: { select: { name: true } } } },
    },
  },
} satisfies Prisma.NotificationDeliveryInclude;

type DeliveryRow = Prisma.NotificationDeliveryGetPayload<{ include: typeof INCLUDE }>;

export const toDeliveryItem = (row: DeliveryRow): NotificationDeliveryItem => ({
  id: row.id,
  status: row.status as DeliveryStatus,
  channel: row.channel as NotificationChannel,
  attempts: row.attempts,
  lastError: row.lastError,
  providerMessageId: row.providerMessageId,
  sentAt: row.sentAt ? row.sentAt.toISOString() : null,
  createdAt: row.createdAt.toISOString(),
  heldUntil: row.heldUntil ? row.heldUntil.toISOString() : null,
  inDigest: row.digestPending === true,
  notification: {
    id: row.notification.id,
    type: row.notification.type,
    typeName: getNotificationType(row.notification.type)?.name ?? row.notification.type,
    title: row.notification.title,
  },
  recipient: {
    userId: row.notification.userId,
    name: row.notification.user ? displayName(row.notification.user) : "Unknown user",
    email: row.notification.user?.email ?? "",
  },
});

export const listDeliveries = async (query: DeliveryLogQuery): Promise<DeliveryLogResponse> => {
  const where: Prisma.NotificationDeliveryWhereInput = query.status ? { status: query.status } : {};

  const [rows, total] = await Promise.all([
    tenantPrisma.notificationDelivery.findMany({
      where,
      include: INCLUDE,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (query.page - 1) * DELIVERY_LOG_PAGE_SIZE,
      take: DELIVERY_LOG_PAGE_SIZE,
    }),
    tenantPrisma.notificationDelivery.count({ where }),
  ]);
  return { items: rows.map(toDeliveryItem), total, page: query.page, pageSize: DELIVERY_LOG_PAGE_SIZE };
};

export type DeliveryContext = { tenantId: string; actorUserId: string };

/**
 * Puts a failed delivery back in the queue. Only `failed` can be retried: a `sent` one would send twice, a
 * `dead` one can never be delivered, and a `queued` one is already on its way. The status flip is conditional,
 * so two people pressing Retry at once enqueue one job — the other gets the 409.
 */
export const retryDelivery = async (deliveryId: string, ctx: DeliveryContext): Promise<NotificationDeliveryItem> =>
  tenantTransaction(async (tx) => {
    const changed = await tx.notificationDelivery.updateMany({
      where: { id: deliveryId, status: "failed" },
      // Spec 45: a retry sends this email now and on its own — not held again, not back into a digest (the digest it
      // was in, if any, stays recorded on `digestId`).
      data: { status: "queued", heldUntil: null, digestPending: false },
    });

    if (changed.count === 0) {
      const existing = await tx.notificationDelivery.findUnique({ where: { id: deliveryId }, select: { status: true } });
      if (!existing) throw new AppError(404, "NOT_FOUND", "Delivery not found");
      throw new AppError(409, "CONFLICT", `Only a failed delivery can be retried — this one is ${existing.status}`);
    }

    // A fresh key per retry round: the original job's key is spent.
    await enqueue(tx, {
      type: EMAIL_JOB_TYPE,
      tenantId: ctx.tenantId,
      payload: { deliveryId },
      idempotencyKey: emailJobKey(deliveryId, `retry-${randomUUID()}`),
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "notification_delivery.retry",
      recordType: "NotificationDelivery",
      recordId: deliveryId,
      diff: { status: { from: "failed", to: "queued" } },
    });

    const row = await tx.notificationDelivery.findUniqueOrThrow({ where: { id: deliveryId }, include: INCLUDE });
    return toDeliveryItem(row);
  });

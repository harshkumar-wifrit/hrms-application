// The `notification.email` job (spec 30, NTF-005): sends one delivery, records the outcome, and on the final
// failure leaves the in-app notice where it is and tells the tenant's admins (NT-24).
//
// Runs inside the tenant's context as a background job (audit source `job`). It is safe to run twice — a retry,
// or a worker that died after sending: it sends only a delivery that is not already `sent`, and its finishing
// write is conditional on the delivery not having been sent meanwhile.
import { z } from "zod";
import type { NotificationChannel } from "@hrms/shared";
import { SYSTEM_ACTOR, writeAudit } from "../../lib/audit.js";
import { linkUrlFor } from "../../lib/auth/auth-links.js";
import { describeSendError, getEmailProvider, PermanentEmailError, portalOrigin, type EmailProvider } from "../../lib/notify/email-provider.js";
import { buildEmail, getNotificationType, type NotificationOverrides } from "../../lib/notify/notification-types.js";
import { notify, resolveUsersWithPermission } from "../../lib/notify/notify.js";
import { tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";

export const emailJobPayloadSchema = z.object({ deliveryId: z.string().min(1).max(100) });

export type EmailAttempt = { attempt: number; maxAttempts: number };

export type EmailOutcome = "sent" | "skipped" | "retrying" | "failed" | "dead";

const ERROR_MAX_LENGTH = 300;
const NT24_SOURCE = "Email delivery";

/** The `linkId` an NT-05 notice carries (spec 31), or null. */
const authLinkId = (data: unknown): string | null => {
  const value = (data as { linkId?: unknown } | null)?.linkId;
  return typeof value === "string" && value !== "" ? value : null;
};

const shorten = (text: string): string => (text.length > ERROR_MAX_LENGTH ? `${text.slice(0, ERROR_MAX_LENGTH - 1)}…` : text);

type LoadedDelivery = NonNullable<Awaited<ReturnType<typeof loadDelivery>>>;

const loadDelivery = (tx: TenantTransactionClient, deliveryId: string) =>
  tx.notificationDelivery.findUnique({
    where: { id: deliveryId },
    include: { notification: { include: { user: { select: { email: true, status: true } } } } },
  });

/** Admins are told once the delivery is out of retries. Never for a failed NT-24 itself — that would never end. */
const raiseFailureNotice = async (tx: TenantTransactionClient, delivery: LoadedDelivery, summary: string): Promise<void> => {
  if (delivery.notification.type === "NT-24") return;
  const admins = await resolveUsersWithPermission(tx, "settings:manage");
  await notify(tx, {
    tenantId: delivery.tenantId,
    type: "NT-24",
    recipients: admins,
    data: { source: NT24_SOURCE, errorSummary: summary },
    link: "/settings?tab=delivery-log",
  });
};

const recordFailure = async (
  delivery: LoadedDelivery,
  status: "queued" | "failed" | "dead",
  summary: string,
  raiseNotice: boolean,
): Promise<void> => {
  await tenantTransaction(async (tx) => {
    // Conditional, so a delivery that was sent in the meantime (a late duplicate run) is not marked failed.
    const changed = await tx.notificationDelivery.updateMany({
      where: { id: delivery.id, status: { in: ["queued", "failed"] } },
      data: { status, lastError: summary, attempts: { increment: 1 } },
    });
    if (changed.count === 0) return;

    if (status !== "queued") {
      await writeAudit(tx, {
        tenantId: delivery.tenantId,
        actorUserId: SYSTEM_ACTOR,
        action: "notification_delivery.failed",
        recordType: "NotificationDelivery",
        recordId: delivery.id,
        diff: { status: { from: delivery.status, to: status }, lastError: { from: null, to: summary } },
      });
    }
    if (raiseNotice) await raiseFailureNotice(tx, delivery, summary);
  });
};

/**
 * Sends one delivery. Returns what happened; throws on a transient failure so the job queue retries (and, on the
 * last attempt, after the delivery is marked `failed` and the admins are told, so the job lands in the dead-letter list).
 */
export const deliverEmail = async (
  deliveryId: string,
  attempt: EmailAttempt,
  provider: EmailProvider = getEmailProvider(),
): Promise<EmailOutcome> => {
  const prepared = await tenantTransaction(async (tx) => {
    const delivery = await loadDelivery(tx, deliveryId);
    if (!delivery) return null;
    const overrideRows = await tx.notificationTemplateOverride.findMany({ where: { type: delivery.notification.type, channel: "email" } });
    // NT-05 (spec 31) names a one-time link row; read it here so the URL can be built below, never stored.
    const linkId = authLinkId(delivery.notification.data);
    const authLink = linkId
      ? await tx.passwordResetToken.findUnique({ where: { id: linkId }, select: { id: true, userId: true, purpose: true, usedAt: true, expiresAt: true } })
      : null;
    return { delivery, overrideRows, linkId, authLink };
  });
  // Not in this tenant (or gone): nothing to do, and nothing to say about another tenant's id.
  if (!prepared) return "skipped";

  const { delivery, overrideRows, linkId, authLink } = prepared;
  if (delivery.status === "sent" || delivery.status === "dead") return "skipped";

  const { notification } = delivery;
  const definition = getNotificationType(notification.type);
  const recipient = notification.user;

  if (!recipient || recipient.status === "disabled") {
    await recordFailure(delivery, "dead", "The recipient's account is disabled", false);
    return "dead";
  }
  if (!definition) {
    await recordFailure(delivery, "dead", `Notification type ${notification.type} no longer exists`, true);
    return "dead";
  }

  const overrides: NotificationOverrides = {};
  for (const row of overrideRows) overrides[row.channel as NotificationChannel] = { subject: row.subject, body: row.body };

  const data = (notification.data ?? {}) as Record<string, string | number | boolean | null>;

  // A reset or invite link is composed now, from the row's id and the server secret. A link that was used, has
  // expired or was replaced by a newer one is not sent: the person would only open a page that refuses it. No
  // admin notice either — that is the normal outcome of asking twice.
  let portalUrl = `${portalOrigin()}${notification.link ?? "/notifications"}`;
  if (linkId) {
    if (!authLink || authLink.userId !== notification.userId || authLink.usedAt || authLink.expiresAt <= new Date()) {
      await recordFailure(delivery, "dead", "The link in this message was used, replaced or has expired", false);
      return "dead";
    }
    portalUrl = await linkUrlFor(authLink.purpose, authLink.id);
  }
  const email = buildEmail(definition, data, { overrides, portalUrl });
  if (!email) {
    await recordFailure(delivery, "dead", `Notification type ${notification.type} has no email template`, true);
    return "dead";
  }

  try {
    const sent = await provider.send({ to: recipient.email, subject: email.subject, text: email.body });
    await tenantTransaction(async (tx) => {
      await tx.notificationDelivery.updateMany({
        where: { id: delivery.id, status: { in: ["queued", "failed"] } },
        data: { status: "sent", lastError: null, providerMessageId: sent.providerMessageId, sentAt: new Date(), attempts: { increment: 1 } },
      });
    });
    return "sent";
  } catch (err) {
    const summary = shorten(err instanceof PermanentEmailError ? err.message : describeSendError(err));
    if (err instanceof PermanentEmailError) {
      // The address does not exist: retrying cannot help, so it ends here — and the admins hear about it.
      await recordFailure(delivery, "dead", summary, true);
      return "dead";
    }
    const lastAttempt = attempt.attempt >= attempt.maxAttempts;
    await recordFailure(delivery, lastAttempt ? "failed" : "queued", summary, lastAttempt);
    throw new Error(summary);
  }
};

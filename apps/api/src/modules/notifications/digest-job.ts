// The daily digest (NTF-003, spec 45). Two jobs, both tenant jobs that run inside the tenant's context as `hrms_app`:
//
//   notification.digest        every 15 minutes (a JobSchedule per tenant). From the company's send time on, collects
//                              each user's pending low-priority emails into one `NotificationDigest` row and enqueues
//                              its send job. Nothing pending for a user → no row, no job, no email.
//   notification.digest-email  sends one digest through the same `EmailProvider` as every other email, and marks its
//                              deliveries sent with it. Retries and the final failure follow the spec 30 email job.
//
// Why it is safe to run twice, or on two workers at once:
//   - a digest is unique per (tenant, user, tenant-local date): a second tick, or a racing worker, finds the row and
//     leaves that user alone;
//   - a delivery is linked to a digest by a conditional update (`digestId IS NULL`), so it can only ever be in one;
//   - the send job's key is per digest, and its finishing writes are conditional on the digest not being sent yet.
// Missed ticks are recovered: the tick is due at any time after the send time, and it takes every pending delivery
// raised before today's send time — older ones included — so a day without a run is carried into the next.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { SYSTEM_ACTOR, writeAudit } from "../../lib/audit.js";
import { describeSendError, getEmailProvider, PermanentEmailError, portalOrigin, type EmailProvider } from "../../lib/notify/email-provider.js";
import { digestCutoff, digestDue, digestEmailJobKey, digestSendAfter, planDigests } from "../../lib/notify/delivery-plan.js";
import { DIGEST_NOTIFICATION, DIGEST_TEMPLATE_TYPE, buildEmail, type NotificationOverrides } from "../../lib/notify/notification-types.js";
import { loadCompanySettings, loadUserSettings, type CompanyDeliverySettings } from "../../lib/notify/notification-settings.js";
import { notify, resolveUsersWithPermission } from "../../lib/notify/notify.js";
import { effectiveQuietWindow } from "../../lib/notify/quiet-hours.js";
import { getTenantContext, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { enqueue } from "../../jobs/enqueue.js";

import { DIGEST_EMAIL_JOB_TYPE } from "./digest-schedule.js";

export { DIGEST_EMAIL_JOB_TYPE, DIGEST_TICK_JOB_TYPE, digestSchedule } from "./digest-schedule.js";

export const digestEmailJobPayloadSchema = z.object({ digestId: z.string().min(1).max(100) });

const ERROR_MAX_LENGTH = 300;
const ITEM_TITLE_MAX_LENGTH = 200;
const NT24_SOURCE = "Daily digest email";

const shorten = (text: string, max = ERROR_MAX_LENGTH): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** "2026-12-04" → "4 Dec 2026". The date is already the tenant's local one, so it is read as a plain calendar day. */
export const formatLocalDate = (isoDate: string): string =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${isoDate}T00:00:00.000Z`));

const requireTenantId = (): string => {
  const context = getTenantContext();
  if (!context) throw new Error("The digest job runs inside its tenant's context");
  return context.tenantId;
};

export type DigestTickResult = { due: boolean; localDate: string | null; created: number; skipped: number };

/** Thrown inside a user's transaction when nothing could be linked, so the empty digest row is rolled back. */
class NothingToDigest extends Error {}

type CreateOutcome = "created" | "exists" | "empty";

const createDigest = async (
  tx: TenantTransactionClient,
  input: { tenantId: string; userId: string; localDate: string; deliveryIds: string[]; company: CompanyDeliverySettings; now: Date },
): Promise<CreateOutcome> => {
  const key = { tenantId_userId_localDate: { tenantId: input.tenantId, userId: input.userId, localDate: input.localDate } };
  if (await tx.notificationDigest.findUnique({ where: key, select: { id: true } })) return "exists";

  const user = (await loadUserSettings(tx, [input.userId])).get(input.userId);
  const quietWindow = effectiveQuietWindow(input.company.quietHours, user?.quietHours ?? null);
  const sendAfter = digestSendAfter(input.now, quietWindow, input.company.timeZone);

  // ON CONFLICT DO NOTHING: a racing worker's row wins and this one stands back (read again below).
  const id = randomUUID();
  await tx.notificationDigest.createMany({
    data: [{ id, tenantId: input.tenantId, userId: input.userId, localDate: input.localDate, itemCount: input.deliveryIds.length, sendAfter }],
    skipDuplicates: true,
  });
  const digest = await tx.notificationDigest.findUnique({ where: key, select: { id: true } });
  if (!digest || digest.id !== id) return "exists";

  const linked = await tx.notificationDelivery.updateMany({
    where: { id: { in: input.deliveryIds }, digestPending: true, digestId: null, status: "queued" },
    data: { digestId: id },
  });
  if (linked.count === 0) throw new NothingToDigest();
  if (linked.count !== input.deliveryIds.length) {
    await tx.notificationDigest.update({ where: { id }, data: { itemCount: linked.count } });
  }

  await enqueue(tx, {
    type: DIGEST_EMAIL_JOB_TYPE,
    tenantId: input.tenantId,
    payload: { digestId: id },
    idempotencyKey: digestEmailJobKey(id, 0),
    runAt: sendAfter,
  });
  return "created";
};

/**
 * One tick of the tenant's digest schedule. Each user is handled in their own transaction, so one bad row never stops
 * the rest; if any failed, it throws at the end and the queue retries the tick (the users already done are skipped).
 */
export const runDigestTick = async (now: Date = new Date()): Promise<DigestTickResult> => {
  const tenantId = requireTenantId();
  const company = await tenantTransaction((tx) => loadCompanySettings(tx, tenantId));
  if (!company) return { due: false, localDate: null, created: 0, skipped: 0 };

  const { due, localDate } = digestDue(now, company.digestSendAt, company.timeZone);
  if (!due) return { due: false, localDate, created: 0, skipped: 0 };

  const cutoff = digestCutoff(now, localDate, company.digestSendAt, company.timeZone);
  const pending = await tenantTransaction((tx) =>
    tx.notificationDelivery.findMany({
      where: { digestPending: true, digestId: null, status: "queued", createdAt: { lt: cutoff } },
      select: { id: true, createdAt: true, notification: { select: { userId: true } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  );
  const groups = planDigests(
    pending.map((row) => ({ deliveryId: row.id, userId: row.notification.userId, createdAt: row.createdAt })),
    cutoff,
  );

  const result: DigestTickResult = { due: true, localDate, created: 0, skipped: 0 };
  const failures: string[] = [];
  for (const [userId, deliveryIds] of groups) {
    try {
      const outcome = await tenantTransaction((tx) => createDigest(tx, { tenantId, userId, localDate, deliveryIds, company, now }));
      if (outcome === "created") result.created += 1;
      else result.skipped += 1;
    } catch (err) {
      if (err instanceof NothingToDigest) {
        result.skipped += 1;
        continue;
      }
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }
  if (failures.length > 0) throw new Error(`${failures.length} digest(s) could not be created: ${shorten(failures[0]!)}`);
  return result;
};

// ── Sending ────────────────────────────────────────────────────────────────────────────────────

export type DigestOutcome = "sent" | "skipped" | "dead";

type LoadedDigest = NonNullable<Awaited<ReturnType<typeof loadDigest>>>;

const loadDigest = (tx: TenantTransactionClient, digestId: string) =>
  tx.notificationDigest.findUnique({
    where: { id: digestId },
    include: {
      user: { select: { email: true, status: true } },
      deliveries: {
        where: { status: "queued" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, notification: { select: { title: true, link: true } } },
      },
    },
  });

/**
 * The list the digest template renders as `{{itemList}}`: each notice's in-app TITLE (already rendered from whitelisted
 * variables when it was raised — never `data`, never a protected field) and a link into the portal.
 */
export const buildItemList = (items: readonly { title: string; link: string | null }[], origin: string): string =>
  items.map((item) => `• ${shorten(item.title.replace(/\s+/g, " ").trim(), ITEM_TITLE_MAX_LENGTH)}\n  ${origin}${item.link ?? "/notifications"}`).join("\n");

const recordDigestFailure = async (digest: LoadedDigest, status: "queued" | "failed" | "dead", summary: string, raiseNotice: boolean): Promise<void> => {
  await tenantTransaction(async (tx) => {
    const changed = await tx.notificationDigest.updateMany({
      where: { id: digest.id, status: { in: ["queued", "failed"] } },
      data: { status, lastError: summary, attempts: { increment: 1 } },
    });
    if (changed.count === 0) return;
    if (status === "queued") return;

    // The individual rows show the same outcome in the delivery log, where an admin can retry each one on its own.
    await tx.notificationDelivery.updateMany({
      where: { digestId: digest.id, status: { in: ["queued", "failed"] } },
      data: { status, lastError: `Daily digest: ${summary}`, attempts: { increment: 1 } },
    });
    await writeAudit(tx, {
      tenantId: digest.tenantId,
      actorUserId: SYSTEM_ACTOR,
      action: "notification_digest.failed",
      recordType: "NotificationDigest",
      recordId: digest.id,
      diff: { status: { from: digest.status, to: status }, lastError: { from: null, to: summary } },
    });
    if (raiseNotice) {
      const admins = await resolveUsersWithPermission(tx, "settings:manage");
      await notify(tx, {
        tenantId: digest.tenantId,
        type: "NT-24",
        recipients: admins,
        data: { source: NT24_SOURCE, errorSummary: summary },
        link: "/settings?tab=delivery-log",
      });
    }
  });
};

/**
 * Sends one digest. Returns what happened; throws on a transient failure so the queue retries it (on the last attempt,
 * after marking the digest and its deliveries `failed` and telling the admins, so the job lands in the dead-letter list).
 */
export const deliverDigest = async (
  digestId: string,
  attempt: { attempt: number; maxAttempts: number },
  provider: EmailProvider = getEmailProvider(),
): Promise<DigestOutcome> => {
  const prepared = await tenantTransaction(async (tx) => {
    const digest = await loadDigest(tx, digestId);
    if (!digest) return null;
    const overrideRows = await tx.notificationTemplateOverride.findMany({ where: { type: DIGEST_TEMPLATE_TYPE, channel: "email" } });
    return { digest, overrideRows };
  });
  // Not in this tenant (or gone): nothing to do, and nothing to say about another tenant's id.
  if (!prepared) return "skipped";
  const { digest, overrideRows } = prepared;
  if (digest.status === "sent" || digest.status === "dead") return "skipped";

  if (!digest.user || digest.user.status === "disabled") {
    await recordDigestFailure(digest, "dead", "The recipient's account is disabled", false);
    return "dead";
  }
  // No empty email, ever: every item was sent or retried on its own meanwhile.
  if (digest.deliveries.length === 0) {
    await recordDigestFailure(digest, "dead", "Nothing left to send — every item was delivered another way", false);
    return "dead";
  }

  const overrides: NotificationOverrides = {};
  for (const row of overrideRows) overrides.email = { subject: row.subject, body: row.body };

  const origin = portalOrigin();
  const email = buildEmail(
    DIGEST_NOTIFICATION,
    {
      itemCount: digest.deliveries.length,
      digestDate: formatLocalDate(digest.localDate),
      itemList: buildItemList(
        digest.deliveries.map((delivery) => delivery.notification),
        origin,
      ),
    },
    { overrides, portalUrl: `${origin}/notifications` },
  );
  if (!email) {
    await recordDigestFailure(digest, "dead", "The digest has no email template", true);
    return "dead";
  }

  try {
    const sent = await provider.send({ to: digest.user.email, subject: email.subject, text: email.body });
    const sentAt = new Date();
    await tenantTransaction(async (tx) => {
      const changed = await tx.notificationDigest.updateMany({
        where: { id: digest.id, status: { in: ["queued", "failed"] } },
        data: { status: "sent", lastError: null, providerMessageId: sent.providerMessageId, sentAt, attempts: { increment: 1 }, itemCount: digest.deliveries.length },
      });
      if (changed.count === 0) return;
      await tx.notificationDelivery.updateMany({
        where: { id: { in: digest.deliveries.map((delivery) => delivery.id) }, digestId: digest.id, status: { in: ["queued", "failed"] } },
        data: { status: "sent", lastError: null, providerMessageId: sent.providerMessageId, sentAt, attempts: { increment: 1 } },
      });
    });
    return "sent";
  } catch (err) {
    const summary = shorten(err instanceof PermanentEmailError ? err.message : describeSendError(err));
    if (err instanceof PermanentEmailError) {
      await recordDigestFailure(digest, "dead", summary, true);
      return "dead";
    }
    const lastAttempt = attempt.attempt >= attempt.maxAttempts;
    await recordDigestFailure(digest, lastAttempt ? "failed" : "queued", summary, lastAttempt);
    throw new Error(summary);
  }
};

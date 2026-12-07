// `notify()` — the one way anything raises a notification (spec 30, PRD §6.3). Like `writeAudit()` and `enqueue()`
// it takes the CALLER'S transaction: the notice exists if and only if the change that raised it commits, and the
// email jobs it enqueues commit or roll back with it ("given a rolled-back approval, nobody is told").
//
// What it does, in order:
//   1. checks the type exists and `data` uses only the variables that type whitelists (so a salary figure cannot
//      even be passed — see notification-types.ts);
//   2. keeps only recipients who are active in THIS tenant and, when the notice is about an employee, allowed to
//      see that employee ("a recipient must be allowed to see the linked object");
//   3. applies each recipient's preferences — except that a mandatory category is always delivered, and the in-app
//      notice is written whatever the email preference says;
//   4. writes the Notification rows, one email delivery per recipient who wants one, and one job per delivery.
//   5. (spec 45) plans each email: sent now, held until the recipient's quiet hours end (the job's `runAt`), or left
//      for their daily digest (no job; the digest job collects it). The in-app row is written at once regardless.
import { randomUUID } from "node:crypto";
import { isMandatoryNotificationCategory, type NotificationCategory, type NotificationChannel } from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { enqueue } from "../../jobs/enqueue.js";
import { allowHolderIds, keepEffectiveHolders, loadAccess } from "../access/access.js";
import { renderText, getNotificationType, isMandatoryType, textFor, type NotificationOverrides, type NotificationTypeDefinition } from "./notification-types.js";
import { planEmail, type EmailPlan } from "./delivery-plan.js";
import { digestEnabledFor, loadCompanySettings, loadUserSettings } from "./notification-settings.js";
import { effectiveQuietWindow } from "./quiet-hours.js";
import { canReachEmployee } from "../access/scope.js";
import { getTenantContext, type TenantTransactionClient } from "../tenant-scope.js";
import { hasPermission, OWNER_PERMISSIONS, type Permission } from "../access/rbac.js";
import { ownerUserIdOf } from "../access/ownership.js";

export const EMAIL_JOB_TYPE = "notification.email";

/** A caller asked for something `notify()` will not do — a programming error, never user input. */
export class NotifyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotifyError";
  }
}

export type NotifyValue = string | number | boolean | null;

export type NotifyParams = {
  tenantId: string;
  /** `NT-01` … */
  type: string;
  /** User ids. Anyone not active in this tenant is skipped, not an error. */
  recipients: readonly string[];
  /** Only the variables the type whitelists. */
  data?: Readonly<Record<string, NotifyValue>>;
  /** A path inside the app, opened from the inbox and appended to the email as a portal link. */
  link?: string | null;
  /** The notice is about this employee: each recipient must be able to see them under `permission`. */
  visibility?: { permission: Permission; employeeId: string };
};

export type SkippedRecipient = { userId: string; reason: "unknown_recipient" | "no_access" | "preference" };

export type NotifyResult = {
  created: { notificationId: string; userId: string; emailDeliveryId: string | null }[];
  skipped: SkippedRecipient[];
};

const VALUE_MAX_LENGTH = 500;
const LINK_MAX_LENGTH = 300;
// A path inside the app: one leading slash (never `//host`), no scheme, nothing a browser would treat as a script.
const APP_PATH = /^\/(?!\/)[A-Za-z0-9\-._~!$&'()*+,;=:@%/?#[\]]*$/;

export const isAppPath = (link: string): boolean => link.length <= LINK_MAX_LENGTH && APP_PATH.test(link);

const cleanValue = (value: NotifyValue): NotifyValue => {
  if (typeof value !== "string") return value;
  const flat = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim();
  return flat.length > VALUE_MAX_LENGTH ? `${flat.slice(0, VALUE_MAX_LENGTH - 1)}…` : flat;
};

/** `data` reduced to the type's whitelist; a key outside it is refused rather than dropped, so a caller finds out. */
export const cleanData = (definition: Pick<NotificationTypeDefinition, "type" | "variables">, data: NotifyParams["data"]): Record<string, NotifyValue> => {
  const cleaned: Record<string, NotifyValue> = {};
  for (const [key, value] of Object.entries(data ?? {})) {
    if (!definition.variables.includes(key)) {
      throw new NotifyError(`Notification ${definition.type} does not accept '${key}' — its variables are ${definition.variables.join(", ")}`);
    }
    cleaned[key] = cleanValue(value);
  }
  return cleaned;
};

type PreferenceRow = { type: string | null; category: NotificationCategory | null; inApp: boolean; email: boolean };

/**
 * What one user wants for a type: their row for that type, else their row for its category, else everything on.
 * A mandatory category is always on, whatever is stored (NTF-002).
 */
export const effectiveChoice = (
  definition: Pick<NotificationTypeDefinition, "type" | "category">,
  rows: readonly PreferenceRow[],
): { inApp: boolean; email: boolean } => {
  if (isMandatoryNotificationCategory(definition.category)) return { inApp: true, email: true };
  const row = rows.find((candidate) => candidate.type === definition.type) ?? rows.find((candidate) => candidate.category === definition.category);
  return row ? { inApp: row.inApp, email: row.email } : { inApp: true, email: true };
};

/**
 * The active users of this tenant whose EFFECTIVE access gives them `permission` at any scope (e.g. who is told an
 * integration failed): role holders plus individual Allow holders, minus anyone an individual Deny removed it from
 * (spec 78 §11) — plus the organization owner, who holds every owner permission through ownership rather than a role
 * (decision OWN-1).
 */
export const resolveUsersWithPermission = async (
  tx: Pick<TenantTransactionClient, "userRole" | "roleGrant" | "userPermissionOverride" | "user" | "legalEntity" | "branch" | "tenant">,
  permission: Permission,
): Promise<string[]> => {
  const rows = await tx.userRole.findMany({
    where: {
      role: { status: "active", grants: { some: { permission, scope: { not: "none" } } } },
      user: { status: { not: "disabled" } },
    },
    select: { userId: true },
  });
  const allowIds = await allowHolderIds(tx, permission);
  const liveAllowIds = allowIds.length
    ? (await tx.user.findMany({ where: { id: { in: allowIds }, status: { not: "disabled" } }, select: { id: true } })).map((user) => user.id)
    : [];
  const tenantId = getTenantContext()?.tenantId;
  const ownerId = tenantId && (OWNER_PERMISSIONS as readonly string[]).includes(permission) ? await ownerUserIdOf(tx, tenantId) : null;
  const liveOwnerId = ownerId
    ? (await tx.user.findFirst({ where: { id: ownerId, status: { not: "disabled" } }, select: { id: true } }))?.id ?? null
    : null;
  const candidates = [...new Set([...rows.map((row) => row.userId), ...liveAllowIds, ...(liveOwnerId ? [liveOwnerId] : [])])];
  return keepEffectiveHolders(tx, candidates, (access) => hasPermission(access, permission));
};

export const emailJobKey = (deliveryId: string, round: string | number): string => `notification-email:${deliveryId}:${round}`;

const SEND_NOW: EmailPlan = { mode: "immediate" };

/**
 * Spec 45: a function giving each recipient's email plan. An urgent or immediate type always goes now, so nothing is
 * read for it — security notices and the PRD's "Immediately" types behave exactly as in spec 30.
 */
const emailPlanner = async (
  tx: TenantTransactionClient,
  tenantId: string,
  definition: NotificationTypeDefinition,
  userIds: readonly string[],
): Promise<(userId: string) => EmailPlan> => {
  if (userIds.length === 0 || definition.deliveryPriority === "urgent" || definition.immediate) return () => SEND_NOW;
  const company = await loadCompanySettings(tx, tenantId);
  if (!company) return () => SEND_NOW;
  const users = await loadUserSettings(tx, userIds);
  const now = new Date();
  const mandatory = isMandatoryType(definition);
  return (userId) => {
    const user = users.get(userId);
    return planEmail({
      deliveryPriority: definition.deliveryPriority,
      immediate: definition.immediate,
      mandatory,
      digestEnabled: digestEnabledFor(company, user),
      quietWindow: effectiveQuietWindow(company.quietHours, user?.quietHours ?? null),
      timeZone: company.timeZone,
      now,
    });
  };
};

export const notify = async (tx: TenantTransactionClient, params: NotifyParams): Promise<NotifyResult> => {
  const definition = getNotificationType(params.type);
  if (!definition) throw new NotifyError(`Unknown notification type '${params.type}' — add it to notification-types.ts`);

  const context = getTenantContext();
  if (!context || context.tenantId !== params.tenantId) {
    throw new NotifyError("A notification must be raised from inside its own tenant's context");
  }
  if (params.link != null && !isAppPath(params.link)) {
    throw new NotifyError("A notification link must be a path inside the app, such as /core-hr/employees/…");
  }
  const data = cleanData(definition, params.data);

  const wanted = [...new Set(params.recipients)];
  const result: NotifyResult = { created: [], skipped: [] };
  if (wanted.length === 0) return result;

  // Scoped to this tenant by the client and by row-level security: another tenant's user id is simply absent.
  const users = await tx.user.findMany({
    where: { id: { in: wanted }, status: { not: "disabled" } },
    select: { id: true, email: true, employeeId: true },
  });
  const byId = new Map(users.map((user) => [user.id, user]));

  const allowed: typeof users = [];
  for (const userId of wanted) {
    const user = byId.get(userId);
    if (!user) {
      result.skipped.push({ userId, reason: "unknown_recipient" });
      continue;
    }
    if (params.visibility) {
      const access = await loadAccess(tx, { id: user.id, employeeId: user.employeeId });
      if (!(await canReachEmployee(tx, access, params.visibility.permission, params.visibility.employeeId))) {
        result.skipped.push({ userId, reason: "no_access" });
        continue;
      }
    }
    allowed.push(user);
  }
  if (allowed.length === 0) return result;

  const preferenceRows = await tx.notificationPreference.findMany({
    where: { userId: { in: allowed.map((user) => user.id) }, OR: [{ type: definition.type }, { category: definition.category }] },
    select: { userId: true, type: true, category: true, inApp: true, email: true },
  });
  const overrideRows = await tx.notificationTemplateOverride.findMany({ where: { type: definition.type } });
  const overrides: NotificationOverrides = {};
  for (const row of overrideRows) overrides[row.channel as NotificationChannel] = { subject: row.subject, body: row.body };

  // The in-app text; a type with no in-app channel stores its email text so the row is never empty.
  const stored = textFor(definition, "in_app", overrides) ?? textFor(definition, "email", overrides);
  if (!stored) throw new NotifyError(`Notification ${definition.type} has no template`);
  const text = renderText(definition, stored, data);

  const hasInAppChannel = definition.channels.includes("in_app");
  const hasEmailChannel = definition.channels.includes("email");

  const notificationRows: Prisma.NotificationCreateManyInput[] = [];
  const deliveryRows: Prisma.NotificationDeliveryCreateManyInput[] = [];

  // Spec 45: the company's and the recipients' delivery settings, read once per call and only when an email may go.
  const planFor = await emailPlanner(tx, params.tenantId, definition, hasEmailChannel ? allowed.map((user) => user.id) : []);

  for (const user of allowed) {
    const choice = effectiveChoice(
      definition,
      preferenceRows.filter((row) => row.userId === user.id),
    );
    const inApp = hasInAppChannel && choice.inApp;
    const email = hasEmailChannel && choice.email && user.email.trim() !== "";
    if (!inApp && !email) {
      result.skipped.push({ userId: user.id, reason: "preference" });
      continue;
    }

    const notificationId = randomUUID();
    notificationRows.push({
      id: notificationId,
      tenantId: params.tenantId,
      userId: user.id,
      type: definition.type,
      category: definition.category,
      title: text.subject,
      body: text.body,
      link: params.link ?? null,
      ...(Object.keys(data).length > 0 ? { data: data as Prisma.InputJsonValue } : {}),
      inApp,
    });

    let deliveryId: string | null = null;
    if (email) {
      deliveryId = randomUUID();
      const plan = planFor(user.id);
      deliveryRows.push({
        id: deliveryId,
        tenantId: params.tenantId,
        notificationId,
        channel: "email",
        status: "queued",
        ...(plan.mode === "held" ? { heldUntil: plan.until } : {}),
        ...(plan.mode === "digest" ? { digestPending: true } : {}),
      });
    }
    result.created.push({ notificationId, userId: user.id, emailDeliveryId: deliveryId });
  }

  if (notificationRows.length === 0) return result;

  await tx.notification.createMany({ data: notificationRows });
  if (deliveryRows.length > 0) {
    await tx.notificationDelivery.createMany({ data: deliveryRows });
    for (const delivery of deliveryRows) {
      // A digest delivery has no job of its own: the daily digest job collects it.
      if (delivery.digestPending) continue;
      await enqueue(tx, {
        type: EMAIL_JOB_TYPE,
        tenantId: params.tenantId,
        payload: { deliveryId: delivery.id },
        idempotencyKey: emailJobKey(delivery.id!, 0),
        ...(delivery.heldUntil ? { runAt: delivery.heldUntil as Date } : {}),
      });
    }
  }
  return result;
};

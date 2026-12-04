// A user's notification preferences (spec 30, NTF-002): per type, or for a whole category, per channel. The
// mandatory categories — security, payroll, policy — cannot be switched off: the API refuses (400), the screen
// shows them locked with the reason. Everything here is about the caller's own preferences; the user id comes
// from the verified session.
//
// Spec 45 adds the user's own quiet hours (follow the company's, their own window, or none) and their digest switch
// (their own choice, or the company default). Both affect email only; neither can make a mandatory notice optional.
import {
  isMandatoryNotificationCategory,
  MANDATORY_NOTIFICATION_REASON,
  type NotificationCategory,
  type NotificationPreferenceItem,
  type NotificationPreferencesResponse,
  type NotificationUserSettings,
  type UpdateNotificationPreferencesInput,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { NOTIFICATION_TYPES, getNotificationType } from "../../lib/notify/notification-types.js";
import { effectiveChoice } from "../../lib/notify/notify.js";
import { TENANT_NOTIFY_SELECT, type TenantNotifyRow } from "../../lib/notify/notification-settings.js";
import { getTenantContext, tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";

export type PreferenceContext = { tenantId: string; userId: string };

type Change = NonNullable<UpdateNotificationPreferencesInput["changes"]>[number];

type OwnSettingRow = { quietMode: "company" | "custom" | "off"; quietFrom: string | null; quietTo: string | null; digestEnabled: boolean | null };

/** The user's own quiet hours and digest choice beside the company values they fall back to (spec 45). */
export const toUserSettings = (company: TenantNotifyRow, own: OwnSettingRow | null): NotificationUserSettings => ({
  quietHours: {
    mode: own?.quietMode ?? "company",
    from: own?.quietMode === "custom" ? own.quietFrom : null,
    to: own?.quietMode === "custom" ? own.quietTo : null,
    company: { enabled: company.notifyQuietHoursEnabled, from: company.notifyQuietFrom, to: company.notifyQuietTo },
  },
  digest: {
    enabled: own?.digestEnabled ?? company.notifyDigestDefault,
    followsCompany: own?.digestEnabled === null || own?.digestEnabled === undefined,
    companyDefault: company.notifyDigestDefault,
    sendAt: company.notifyDigestSendAt,
  },
  timeZone: company.timezone,
});

const OWN_SETTING_SELECT = { quietMode: true, quietFrom: true, quietTo: true, digestEnabled: true } as const;

const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

/**
 * Runs `write` and, if it lost a race to create the same preference (the unique index let the other request
 * through first), runs it once more: the second pass finds the row and updates it, so two identical requests at
 * once both succeed. A second collision is reported as a conflict rather than looped on.
 */
const withCreateRetry = async <T>(write: () => Promise<T>): Promise<T> => {
  try {
    return await write();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
  try {
    return await write();
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(409, "CONFLICT", "Your preferences were changed at the same time — reload and try again");
    throw err;
  }
};

export const getPreferences = async (userId: string): Promise<NotificationPreferencesResponse> => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("Preferences are read inside the tenant's context");
  const [rows, company, own] = await Promise.all([
    tenantPrisma.notificationPreference.findMany({
      where: { userId },
      select: { type: true, category: true, inApp: true, email: true },
    }),
    tenantPrisma.tenant.findUnique({ where: { id: tenantId }, select: TENANT_NOTIFY_SELECT }),
    tenantPrisma.notificationUserSetting.findFirst({ where: { userId }, select: OWN_SETTING_SELECT }),
  ]);
  if (!company) throw new AppError(404, "NOT_FOUND", "Company not found");

  const items: NotificationPreferenceItem[] = NOTIFICATION_TYPES.map((definition) => {
    const choice = effectiveChoice(definition, rows);
    const hasInApp = definition.channels.includes("in_app");
    const hasEmail = definition.channels.includes("email");
    return {
      type: definition.type,
      name: definition.name,
      description: definition.description,
      category: definition.category,
      mandatory: isMandatoryNotificationCategory(definition.category),
      hasInApp,
      hasEmail,
      inApp: hasInApp && choice.inApp,
      email: hasEmail && choice.email,
      deliveryPriority: definition.deliveryPriority,
      immediate: definition.immediate,
    };
  });
  return { items, mandatoryReason: MANDATORY_NOTIFICATION_REASON, ...toUserSettings(company, own) };
};

const invalid = (message: string): AppError => new AppError(400, "VALIDATION_ERROR", message, "changes");

/** The category a change is about — its own, or its type's. Throws for a type that does not exist or lacks the channel. */
const categoryOf = (change: Change): NotificationCategory => {
  if (change.category) return change.category;
  const definition = getNotificationType(change.type!);
  if (!definition) throw invalid(`There is no notification type ${change.type}`);
  if (change.inApp !== undefined && !definition.channels.includes("in_app")) throw invalid(`${definition.type} is sent by email only`);
  if (change.email !== undefined && !definition.channels.includes("email")) throw invalid(`${definition.type} has no email`);
  return definition.category;
};

const attemptedOff = (change: Change): boolean => change.inApp === false || change.email === false;

/**
 * Applies the changes in one transaction. A change that would switch off a mandatory category refuses the whole
 * request with a 400 — and leaves its own audit row, written in a transaction of its own because the refusal
 * rolls the main one back (an attempt to silence security notices is worth a record).
 */
export const updatePreferences = async (input: UpdateNotificationPreferencesInput, ctx: PreferenceContext): Promise<NotificationPreferencesResponse> => {
  const changes = input.changes ?? [];
  for (const change of changes) {
    const category = categoryOf(change);
    if (isMandatoryNotificationCategory(category) && attemptedOff(change)) {
      await tenantTransaction((tx) =>
        writeAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: "notification_preference.refused",
          recordType: "NotificationPreference",
          recordId: change.type ?? category,
          diff: {
            ...(change.inApp === false ? { inApp: { from: true, to: false } } : {}),
            ...(change.email === false ? { email: { from: true, to: false } } : {}),
          },
        }),
      );
      throw invalid(MANDATORY_NOTIFICATION_REASON);
    }
  }

  await withCreateRetry(() =>
    tenantTransaction(async (tx) => {
      for (const change of changes) {
        const where = { userId: ctx.userId, type: change.type ?? null, category: change.type ? null : (change.category ?? null) };
        const existing = await tx.notificationPreference.findFirst({ where });
        const values = {
          ...(change.inApp !== undefined ? { inApp: change.inApp } : {}),
          ...(change.email !== undefined ? { email: change.email } : {}),
        };
        if (existing) {
          await tx.notificationPreference.update({ where: { id: existing.id }, data: values });
        } else {
          await tx.notificationPreference.create({ data: { tenantId: ctx.tenantId, ...where, ...values } });
        }
      }

      // Spec 45: the user's own quiet hours and digest choice — one row per user, created on first change.
      if (input.quietHours || input.digest) {
        const values = {
          ...(input.quietHours
            ? {
                quietMode: input.quietHours.mode,
                quietFrom: input.quietHours.mode === "custom" ? (input.quietHours.from ?? null) : null,
                quietTo: input.quietHours.mode === "custom" ? (input.quietHours.to ?? null) : null,
              }
            : {}),
          ...(input.digest ? { digestEnabled: input.digest.enabled } : {}),
        };
        const existing = await tx.notificationUserSetting.findFirst({ where: { userId: ctx.userId }, select: { id: true } });
        if (existing) {
          await tx.notificationUserSetting.update({ where: { id: existing.id }, data: values });
        } else {
          await tx.notificationUserSetting.create({ data: { tenantId: ctx.tenantId, userId: ctx.userId, ...values } });
        }
      }
    }),
  );

  return getPreferences(ctx.userId);
};

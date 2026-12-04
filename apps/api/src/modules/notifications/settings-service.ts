// The company's notification settings (spec 45): quiet hours for non-urgent email and the daily digest's default and
// send time. Stored on the tenant's own row, like the sign-in policy (spec 31), and edited in Settings → Notifications
// by `settings:manage`. Every change is audited; an unchanged save writes nothing. Times are "HH:MM" in the tenant's
// time zone. A change applies to email raised from then on: an email already held keeps its release time (T-5).
import type { NotificationSettings, NotificationSettingsInput, NotificationSettingsResponse } from "@hrms/shared";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { TENANT_NOTIFY_SELECT, toNotificationSettings } from "../../lib/notify/notification-settings.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";

export type SettingsContext = { tenantId: string; actorUserId: string };

const FIELDS = ["quietHoursEnabled", "quietFrom", "quietTo", "digestDefault", "digestSendAt"] as const satisfies readonly (keyof NotificationSettings)[];

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Company not found");

/** Changed fields only, as `{ from, to }` pairs. */
export const diffNotificationSettings = (current: NotificationSettings, next: NotificationSettings): AuditDiff => {
  const diff: AuditDiff = {};
  for (const field of FIELDS) {
    if (current[field] !== next[field]) diff[field] = { from: current[field], to: next[field] };
  }
  return diff;
};

// The tenant is addressed by the tenantId withTenant took from the verified token, never by a parameter.
export const getNotificationSettings = async (tenantId: string): Promise<NotificationSettingsResponse> => {
  const row = await tenantPrisma.tenant.findUnique({ where: { id: tenantId }, select: TENANT_NOTIFY_SELECT });
  if (!row) throw notFound();
  return { settings: toNotificationSettings(row), timeZone: row.timezone };
};

export const updateNotificationSettings = async (input: NotificationSettingsInput, ctx: SettingsContext): Promise<NotificationSettingsResponse> =>
  tenantTransaction(async (tx) => {
    const row = await tx.tenant.findUnique({ where: { id: ctx.tenantId }, select: TENANT_NOTIFY_SELECT });
    if (!row) throw notFound();
    const current = toNotificationSettings(row);

    const diff = diffNotificationSettings(current, input);
    if (Object.keys(diff).length === 0) return { settings: current, timeZone: row.timezone };

    const updated = await tx.tenant.update({
      where: { id: ctx.tenantId },
      data: {
        notifyQuietHoursEnabled: input.quietHoursEnabled,
        notifyQuietFrom: input.quietFrom,
        notifyQuietTo: input.quietTo,
        notifyDigestDefault: input.digestDefault,
        notifyDigestSendAt: input.digestSendAt,
      },
      select: TENANT_NOTIFY_SELECT,
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "notification_settings.update",
      recordType: "Tenant",
      recordId: ctx.tenantId,
      diff,
    });
    return { settings: toNotificationSettings(updated), timeZone: updated.timezone };
  });

// The company's and each user's delivery settings (spec 45), read inside the caller's tenant transaction. The company's
// live on its `Tenant` row (like the sign-in policy, spec 31); a user's in `NotificationUserSetting` (absent = follow
// the company). Both are read through the tenant-scoped client, so another tenant's values are never visible.
import type { NotificationSettings } from "@hrms/shared";
import type { TenantTransactionClient } from "../tenant-scope.js";
import type { CompanyQuietHours, UserQuietHours } from "./quiet-hours.js";

export const TENANT_NOTIFY_SELECT = {
  timezone: true,
  notifyQuietHoursEnabled: true,
  notifyQuietFrom: true,
  notifyQuietTo: true,
  notifyDigestDefault: true,
  notifyDigestSendAt: true,
} as const;

export type TenantNotifyRow = {
  timezone: string;
  notifyQuietHoursEnabled: boolean;
  notifyQuietFrom: string;
  notifyQuietTo: string;
  notifyDigestDefault: boolean;
  notifyDigestSendAt: string;
};

export type CompanyDeliverySettings = {
  timeZone: string;
  quietHours: CompanyQuietHours;
  digestDefault: boolean;
  digestSendAt: string;
};

export const companySettingsOf = (row: TenantNotifyRow): CompanyDeliverySettings => ({
  timeZone: row.timezone,
  quietHours: { enabled: row.notifyQuietHoursEnabled, from: row.notifyQuietFrom, to: row.notifyQuietTo },
  digestDefault: row.notifyDigestDefault,
  digestSendAt: row.notifyDigestSendAt,
});

export const toNotificationSettings = (row: TenantNotifyRow): NotificationSettings => ({
  quietHoursEnabled: row.notifyQuietHoursEnabled,
  quietFrom: row.notifyQuietFrom,
  quietTo: row.notifyQuietTo,
  digestDefault: row.notifyDigestDefault,
  digestSendAt: row.notifyDigestSendAt,
});

export const loadCompanySettings = async (tx: Pick<TenantTransactionClient, "tenant">, tenantId: string): Promise<CompanyDeliverySettings | null> => {
  const row = await tx.tenant.findUnique({ where: { id: tenantId }, select: TENANT_NOTIFY_SELECT });
  return row ? companySettingsOf(row) : null;
};

export type UserDeliverySettings = { quietHours: UserQuietHours; digestEnabled: boolean | null };

export const loadUserSettings = async (
  tx: Pick<TenantTransactionClient, "notificationUserSetting">,
  userIds: readonly string[],
): Promise<Map<string, UserDeliverySettings>> => {
  if (userIds.length === 0) return new Map();
  const rows = await tx.notificationUserSetting.findMany({
    where: { userId: { in: [...userIds] } },
    select: { userId: true, quietMode: true, quietFrom: true, quietTo: true, digestEnabled: true },
  });
  return new Map(
    rows.map((row) => [row.userId, { quietHours: { mode: row.quietMode, from: row.quietFrom, to: row.quietTo }, digestEnabled: row.digestEnabled }]),
  );
};

/** The user's own digest choice, else the company default. */
export const digestEnabledFor = (company: Pick<CompanyDeliverySettings, "digestDefault">, user: UserDeliverySettings | undefined): boolean =>
  user?.digestEnabled ?? company.digestDefault;

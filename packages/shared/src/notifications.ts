import { z } from "zod";

// ─────────── Notifications (spec 30) ───────────

export const NOTIFICATION_CATEGORIES = ["security", "approval", "payroll", "policy", "general"] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** Categories a user cannot switch off (NTF-002, PRD §6.3): security, payroll, policy acknowledgement. */
export const MANDATORY_NOTIFICATION_CATEGORIES = ["security", "payroll", "policy"] as const satisfies readonly NotificationCategory[];

export const isMandatoryNotificationCategory = (category: NotificationCategory): boolean =>
  (MANDATORY_NOTIFICATION_CATEGORIES as readonly NotificationCategory[]).includes(category);

export const NOTIFICATION_CHANNELS = ["in_app", "email"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const DELIVERY_STATUSES = ["queued", "sent", "failed", "dead"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

// ─────────── Notifications v2 (spec 45): delivery priority, quiet hours, digest ───────────

/**
 * How urgently a type's EMAIL must go (spec 45). Separate from the PRD §16 "Priority" column (P0/P1), which is the
 * requirement's build priority. `urgent` is never held or digested; `normal` waits for quiet hours unless the type is
 * marked immediate; only `low` may go into the daily digest. Set in code per type — a tenant cannot change it.
 */
export const DELIVERY_PRIORITIES = ["urgent", "normal", "low"] as const;
export type DeliveryPriority = (typeof DELIVERY_PRIORITIES)[number];

export const DELIVERY_PRIORITY_LABELS: Record<DeliveryPriority, string> = { urgent: "Urgent", normal: "Normal", low: "Low" };

/** A user's quiet hours: the company's, their own window, or none. */
export const QUIET_HOURS_MODES = ["company", "custom", "off"] as const;
export type QuietHoursMode = (typeof QUIET_HOURS_MODES)[number];

/** "HH:MM" on a 24-hour clock, in the tenant's time zone. */
export const TIME_OF_DAY = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const timeOfDaySchema = z.string().trim().regex(TIME_OF_DAY, "Enter a time like 21:00");

/** The digest goes out on a 15-minute tick, so its time is a quarter hour. */
export const isQuarterHour = (value: string): boolean => TIME_OF_DAY.test(value) && Number(value.slice(3)) % 15 === 0;

/** The company's notification settings (Settings → Notifications, `settings:manage`). Times are tenant-local. */
export type NotificationSettings = {
  quietHoursEnabled: boolean;
  quietFrom: string;
  quietTo: string;
  /** The digest switch every user starts with; each user may change their own. */
  digestDefault: boolean;
  digestSendAt: string;
};

export type NotificationSettingsResponse = { settings: NotificationSettings; timeZone: string };

export const notificationSettingsSchema = z
  .object({
    quietHoursEnabled: z.boolean(),
    quietFrom: timeOfDaySchema,
    quietTo: timeOfDaySchema,
    digestDefault: z.boolean(),
    digestSendAt: timeOfDaySchema.refine(isQuarterHour, "Choose a time on the quarter hour, like 08:30"),
  })
  .refine((value) => value.quietFrom !== value.quietTo, { message: "Start and end must be different times", path: ["quietTo"] });

export type NotificationSettingsInput = z.infer<typeof notificationSettingsSchema>;

/** The user's own quiet hours and digest choice, with the company values they fall back to. */
export type NotificationUserSettings = {
  quietHours: {
    mode: QuietHoursMode;
    /** Set only for `custom`. */
    from: string | null;
    to: string | null;
    company: { enabled: boolean; from: string; to: string };
  };
  digest: {
    /** The effective choice: the user's own, else the company default. */
    enabled: boolean;
    /** True when the user has not chosen and the company default applies. */
    followsCompany: boolean;
    companyDefault: boolean;
    sendAt: string;
  };
  timeZone: string;
};

/** One notice in the inbox. Never carries `data`: the text is already rendered. */
export type NotificationItem = {
  id: string;
  /** `NT-01` … */
  type: string;
  category: NotificationCategory;
  title: string;
  body: string;
  /** A path inside the app, or null. */
  link: string | null;
  /** ISO time the user read it, or null while unread. */
  readAt: string | null;
  createdAt: string;
};

export const NOTIFICATION_PAGE_SIZE = 20;

// Forgiving like the other list queries: a stale or hand-edited value falls back to "no filter".
export const notificationListQuerySchema = z.object({
  unread: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional()
    .catch(undefined),
  category: z.enum(NOTIFICATION_CATEGORIES).optional().catch(undefined),
  /** Opaque: the `nextCursor` of the previous page. */
  cursor: z.string().trim().min(1).max(200).optional().catch(undefined),
  limit: z.coerce.number().int().min(1).max(50).catch(NOTIFICATION_PAGE_SIZE),
});

export type NotificationListQuery = z.infer<typeof notificationListQuerySchema>;

export type NotificationListResponse = {
  items: NotificationItem[];
  /** Pass as `cursor` for the next page; null on the last one. */
  nextCursor: string | null;
};

export type NotificationUnreadCountResponse = { count: number };

export type NotificationReadAllResponse = { updated: number };

/** One type in the preferences screen. */
export type NotificationPreferenceItem = {
  type: string;
  name: string;
  description: string;
  category: NotificationCategory;
  /** True for a mandatory category: both channels stay on and the screen shows why. */
  mandatory: boolean;
  /** Which channels this type has at all; a type with no in-app channel (NT-05) has no in-app switch. */
  hasInApp: boolean;
  hasEmail: boolean;
  /** Spec 45: `low` emails may go into the daily digest; `urgent` and immediate ones always go at once. */
  deliveryPriority: DeliveryPriority;
  immediate: boolean;
  /** The effective choice: the type's own row, else its category's row, else on. Always true when mandatory. */
  inApp: boolean;
  email: boolean;
};

export type NotificationPreferencesResponse = {
  items: NotificationPreferenceItem[];
  /** The sentence the UI shows beside a locked switch. */
  mandatoryReason: string;
} & NotificationUserSettings;

export const MANDATORY_NOTIFICATION_REASON =
  "Security, payroll and policy notices are always delivered — they cannot be switched off.";

/** A choice for one type, or for a whole category. Omitted channels are left as they are. */
export const notificationPreferenceChangeSchema = z
  .object({
    type: z.string().trim().min(1).max(20).optional(),
    category: z.enum(NOTIFICATION_CATEGORIES).optional(),
    inApp: z.boolean().optional(),
    email: z.boolean().optional(),
  })
  .refine((change) => (change.type === undefined) !== (change.category === undefined), {
    message: "Name either a notification type or a category",
    path: ["type"],
  })
  .refine((change) => change.inApp !== undefined || change.email !== undefined, {
    message: "Choose in-app, email or both",
    path: ["inApp"],
  });

/** Spec 45: the user's own quiet hours. `custom` needs both times; the others ignore them. */
export const userQuietHoursSchema = z
  .object({
    mode: z.enum(QUIET_HOURS_MODES),
    from: timeOfDaySchema.nullish(),
    to: timeOfDaySchema.nullish(),
  })
  .refine((value) => value.mode !== "custom" || (Boolean(value.from) && Boolean(value.to)), {
    message: "Enter both a start and an end time",
    path: ["from"],
  })
  .refine((value) => value.mode !== "custom" || value.from !== value.to, { message: "Start and end must be different times", path: ["to"] });

export const updateNotificationPreferencesSchema = z
  .object({
    changes: z.array(notificationPreferenceChangeSchema).min(1, "Nothing to save").max(50).optional(),
    /** Spec 45. Omitted: unchanged. */
    quietHours: userQuietHoursSchema.optional(),
    /** Spec 45. `enabled: null` goes back to the company default. Omitted: unchanged. */
    digest: z.object({ enabled: z.boolean().nullable() }).optional(),
  })
  .refine((input) => input.changes !== undefined || input.quietHours !== undefined || input.digest !== undefined, {
    message: "Nothing to save",
    path: ["changes"],
  });

export type UpdateNotificationPreferencesInput = z.infer<typeof updateNotificationPreferencesSchema>;

/** One email in the delivery log (NTF-005). */
export type NotificationDeliveryItem = {
  id: string;
  status: DeliveryStatus;
  channel: NotificationChannel;
  attempts: number;
  /** Why the last attempt failed. Truncated; the provider's credentials are never in it. */
  lastError: string | null;
  providerMessageId: string | null;
  sentAt: string | null;
  createdAt: string;
  /** Spec 45: a queued email held by quiet hours goes at this time (ISO); null when not held. */
  heldUntil: string | null;
  /** Spec 45: the email waits for (or went in) the recipient's daily digest instead of going on its own. */
  inDigest: boolean;
  notification: { id: string; type: string; typeName: string; title: string };
  recipient: { userId: string; name: string; email: string };
};

export const DELIVERY_LOG_PAGE_SIZE = 25;

export const deliveryLogQuerySchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
  status: z.enum(DELIVERY_STATUSES).optional().catch(undefined),
});

export type DeliveryLogQuery = z.infer<typeof deliveryLogQuerySchema>;

export type DeliveryLogResponse = { items: NotificationDeliveryItem[]; total: number; page: number; pageSize: number };

export type DeliveryRetryResponse = { item: NotificationDeliveryItem };

/** One type × channel text, with whatever the tenant has overridden. */
export type NotificationTemplateItem = {
  type: string;
  name: string;
  channel: NotificationChannel;
  /** Spec 45, for the editor's list: what the type is about, how urgent its email is, where it goes. */
  description: string;
  category: NotificationCategory;
  deliveryPriority: DeliveryPriority;
  immediate: boolean;
  channels: NotificationChannel[];
  /** One made-up value per variable, for the live preview. Never real data. */
  sampleData: Record<string, string>;
  /** The variables a template for this type may use. Nothing else renders. */
  variables: string[];
  subject: string;
  body: string;
  defaultSubject: string;
  defaultBody: string;
  isOverridden: boolean;
};

export type NotificationTemplatesResponse = { items: NotificationTemplateItem[] };

export const notificationTemplateInputSchema = z.object({
  subject: z.string().trim().min(1, "Enter a subject").max(200, "Keep the subject under 200 characters"),
  body: z.string().trim().min(1, "Enter the message").max(5000, "Keep the message under 5,000 characters"),
});

export type NotificationTemplateInput = z.infer<typeof notificationTemplateInputSchema>;

export type NotificationTemplateResponse = { item: NotificationTemplateItem };

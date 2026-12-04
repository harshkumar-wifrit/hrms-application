import { z } from "zod";
import {
  deliveryLogQuerySchema,
  notificationListQuerySchema,
  notificationSettingsSchema,
  notificationTemplateInputSchema,
  updateNotificationPreferencesSchema,
} from "@hrms/shared";
import type { RouteGuard } from "../../lib/route-guard.js";
import { describeRoute } from "../../openapi/registry.js";
import { isoTimestamp, itemOf, pageOf, row } from "../../openapi/common.js";

const ownDataGuard: RouteGuard = { kind: "tenant-session" };
// Settings belongs to no module, so the log and the templates stay reachable when every subscription has lapsed.
const settingsGuard: RouteGuard = { kind: "tenant", permission: "settings:manage" };

const category = z.enum(["security", "approval", "payroll", "policy", "general"]);
const channel = z.enum(["in_app", "email"]);
const deliveryPriority = z
  .enum(["urgent", "normal", "low"])
  .describe("Spec 45, set in code per type: `urgent` is never held or digested; `normal` waits for quiet hours unless `immediate`; `low` may go into the daily digest.");
const immediate = z.boolean().describe('PRD §16 timing "Immediately": the email goes at once, even in quiet hours, and is never digested.');
const timeOfDay = z.string().describe('"HH:MM", 24-hour, in the company\'s time zone.');

const userSettings = {
  quietHours: row({
    mode: z.enum(["company", "custom", "off"]).describe("Follow the company's quiet hours, use your own window, or none."),
    from: timeOfDay.nullable().describe("Set only for `custom`."),
    to: timeOfDay.nullable().describe("Set only for `custom`."),
    company: row({ enabled: z.boolean(), from: timeOfDay, to: timeOfDay }),
  }),
  digest: row({
    enabled: z.boolean().describe("The effective choice: your own, else the company default."),
    followsCompany: z.boolean(),
    companyDefault: z.boolean(),
    sendAt: timeOfDay.describe("When the company's daily digest goes out."),
  }),
  timeZone: z.string().describe("The company's IANA time zone; every time above is in it."),
};

const notificationItem = row({
  id: z.string(),
  type: z.string().describe("The PRD §16 id, e.g. NT-01."),
  category,
  title: z.string(),
  body: z.string(),
  link: z.string().nullable().describe("A path inside the app."),
  readAt: isoTimestamp.nullable(),
  createdAt: isoTimestamp,
});

const preferences = z.object({
  items: z.array(
    row({
      type: z.string(),
      name: z.string(),
      description: z.string(),
      category,
      mandatory: z.boolean().describe("Security, payroll and policy notices cannot be switched off."),
      hasInApp: z.boolean(),
      hasEmail: z.boolean(),
      inApp: z.boolean(),
      email: z.boolean(),
      deliveryPriority,
      immediate,
    }),
  ),
  mandatoryReason: z.string(),
  ...userSettings,
});

describeRoute({
  method: "get",
  path: "/api/notifications",
  operationId: "notifications.list",
  summary: "The caller's inbox",
  description:
    "Only the caller's own notifications, newest first, with keyset paging: pass `nextCursor` back as `cursor`. An email-only notice is not in the inbox.",
  tag: "notifications",
  guard: ownDataGuard,
  request: { query: notificationListQuerySchema },
  responses: { 200: { description: "A page.", schema: z.object({ items: z.array(notificationItem), nextCursor: z.string().nullable() }) } },
  errors: [400],
});

describeRoute({
  method: "get",
  path: "/api/notifications/unread-count",
  operationId: "notifications.unreadCount",
  summary: "How many unread notifications the caller has",
  tag: "notifications",
  guard: ownDataGuard,
  responses: { 200: { description: "The count.", schema: z.object({ count: z.number().int() }) } },
});

describeRoute({
  method: "post",
  path: "/api/notifications/read-all",
  operationId: "notifications.readAll",
  summary: "Mark all of the caller's notifications as read",
  tag: "notifications",
  guard: ownDataGuard,
  responses: { 200: { description: "How many were unread.", schema: z.object({ updated: z.number().int() }) } },
});

describeRoute({
  method: "post",
  path: "/api/notifications/:id/read",
  operationId: "notifications.markRead",
  summary: "Mark one notification as read",
  description: "Reading twice keeps the first time. Another user's notification, or another tenant's, is a 404.",
  tag: "notifications",
  guard: ownDataGuard,
  request: { params: { id: "Notification id" } },
  responses: { 200: { description: "The notification.", schema: itemOf(notificationItem) } },
});

describeRoute({
  method: "get",
  path: "/api/notifications/preferences",
  operationId: "notifications.getPreferences",
  summary: "The caller's notification preferences",
  description:
    "Every notification type with the caller's effective choice per channel (their type row, else their category row, else on), plus (spec 45) their quiet hours and daily digest choice beside the company defaults.",
  tag: "notifications",
  guard: ownDataGuard,
  responses: { 200: { description: "The preferences.", schema: preferences } },
});

describeRoute({
  method: "patch",
  path: "/api/notifications/preferences",
  operationId: "notifications.updatePreferences",
  summary: "Change the caller's notification preferences",
  description:
    "Each change names a type or a category and the channels to set. A change that would switch off a mandatory category (security, payroll, policy) is a 400 and nothing is saved; the attempt is audited. Spec 45: `quietHours` sets the caller's own quiet hours (`company`, `custom` with both times, or `off`) and `digest.enabled` their digest switch (`null` = the company default). Both affect email only. Send any of the three; omitted parts are unchanged.",
  tag: "notifications",
  guard: ownDataGuard,
  request: {
    body: updateNotificationPreferencesSchema,
    example: {
      changes: [{ type: "NT-12", email: false }],
      quietHours: { mode: "custom", from: "22:00", to: "07:00" },
      digest: { enabled: true },
    },
  },
  responses: { 200: { description: "The preferences after the change.", schema: preferences } },
  errors: [409],
});

const delivery = row({
  id: z.string(),
  status: z.enum(["queued", "sent", "failed", "dead"]),
  channel,
  attempts: z.number().int(),
  lastError: z.string().nullable(),
  providerMessageId: z.string().nullable(),
  sentAt: isoTimestamp.nullable(),
  createdAt: isoTimestamp,
  heldUntil: isoTimestamp.nullable().describe("Spec 45: a queued email held by quiet hours goes at this time."),
  inDigest: z.boolean().describe("Spec 45: the email goes in the recipient's daily digest rather than on its own."),
  notification: row({ id: z.string(), type: z.string(), typeName: z.string(), title: z.string() }),
  recipient: row({ userId: z.string(), name: z.string(), email: z.string() }),
});

describeRoute({
  method: "get",
  path: "/api/settings/notification-deliveries",
  operationId: "notificationDeliveries.list",
  summary: "The email delivery log",
  description: "Every email the system tried to send for the tenant, newest first.",
  tag: "notifications",
  guard: settingsGuard,
  request: { query: deliveryLogQuerySchema },
  responses: { 200: { description: "A page.", schema: pageOf(delivery) } },
});

describeRoute({
  method: "post",
  path: "/api/settings/notification-deliveries/:id/retry",
  operationId: "notificationDeliveries.retry",
  summary: "Retry a failed delivery",
  description: "Only a `failed` delivery can be retried; any other status is a 409. Audited.",
  tag: "notifications",
  guard: settingsGuard,
  request: { params: { id: "Delivery id" } },
  responses: { 200: { description: "The delivery, queued again.", schema: itemOf(delivery) } },
  errors: [409],
});

const template = row({
  type: z.string().describe("The PRD §16 id (NT-01 …), or DIGEST for the daily digest email."),
  name: z.string(),
  channel,
  description: z.string(),
  category,
  deliveryPriority,
  immediate,
  channels: z.array(channel),
  sampleData: z.record(z.string(), z.string()).describe("Made-up values for the editor's live preview, one per variable."),
  variables: z.array(z.string()).describe("The only variables this type's text may use."),
  subject: z.string(),
  body: z.string(),
  defaultSubject: z.string(),
  defaultBody: z.string(),
  isOverridden: z.boolean(),
});

describeRoute({
  method: "get",
  path: "/api/settings/notification-templates",
  operationId: "notificationTemplates.list",
  summary: "Notification texts, with the tenant's overrides",
  description:
    "Every type × channel (and the daily digest email) with its category, delivery priority, whitelisted variables, sample values for a preview, the current text and the default. The priority is fixed in code and cannot be changed here.",
  tag: "notifications",
  guard: settingsGuard,
  responses: { 200: { description: "Every type × channel.", schema: z.object({ items: z.array(template) }) } },
});

describeRoute({
  method: "put",
  path: "/api/settings/notification-templates/:type/:channel",
  operationId: "notificationTemplates.save",
  summary: "Override a notification's text",
  description:
    "Mustache-style: `{{variable}}` and `{{#variable}}…{{/variable}}`. Only the variables listed for the type are allowed; anything else is a 400 naming it. Plain text only: HTML tags and script links are a 400. Audited; an unchanged save writes nothing.",
  tag: "notifications",
  guard: settingsGuard,
  request: {
    params: { type: "Notification type, e.g. NT-01", channel: "`in_app` or `email`" },
    body: notificationTemplateInputSchema,
    example: {
      subject: "Your {{requestType}} request was {{decision}}",
      body: "Hello,\n\n{{decidedBy}} {{decision}} your {{requestType}} request.{{#reason}}\n\nReason: {{reason}}{{/reason}}\n\nRegards,\nHR Team",
    },
  },
  responses: { 200: { description: "Saved.", schema: itemOf(template) } },
  errors: [409],
});

describeRoute({
  method: "delete",
  path: "/api/settings/notification-templates/:type/:channel",
  operationId: "notificationTemplates.reset",
  summary: "Restore a notification's default text",
  tag: "notifications",
  guard: settingsGuard,
  request: { params: { type: "Notification type, e.g. NT-01", channel: "`in_app` or `email`" } },
  responses: { 200: { description: "The default text.", schema: itemOf(template) } },
});

// ── Spec 45: the company's quiet hours and digest ─────────────────────────────────────────────

const notificationSettings = z.object({
  settings: row({
    quietHoursEnabled: z.boolean().describe("Hold non-urgent email during quiet hours. In-app notices are never held."),
    quietFrom: timeOfDay,
    quietTo: timeOfDay,
    digestDefault: z.boolean().describe("The digest switch each user starts with; each user may change their own."),
    digestSendAt: timeOfDay.describe("On the quarter hour."),
  }),
  timeZone: z.string().describe("The company's IANA time zone; every time is in it."),
});

describeRoute({
  method: "get",
  path: "/api/settings/notification-settings",
  operationId: "notificationSettings.get",
  summary: "The company's quiet hours and daily digest settings",
  tag: "notifications",
  guard: settingsGuard,
  responses: { 200: { description: "The settings.", schema: notificationSettings } },
});

describeRoute({
  method: "put",
  path: "/api/settings/notification-settings",
  operationId: "notificationSettings.update",
  summary: "Change the company's quiet hours and daily digest settings",
  description:
    "Quiet hours hold `normal` and `low` emails until the window ends; `urgent` and immediate emails are never held, and in-app notices always appear at once. Start and end must differ; the digest time is on a quarter hour. Applies to email raised from now on. Audited; an unchanged save writes nothing.",
  tag: "notifications",
  guard: settingsGuard,
  request: {
    body: notificationSettingsSchema,
    example: { quietHoursEnabled: true, quietFrom: "21:00", quietTo: "08:00", digestDefault: false, digestSendAt: "08:30" },
  },
  responses: { 200: { description: "The settings after the change.", schema: notificationSettings } },
});

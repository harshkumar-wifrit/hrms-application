// Notifications (spec 30): the signed-in user's inbox and preferences, and the tenant admin's delivery log and
// template overrides. Titles and bodies are rendered from the real default templates in `notification-types.ts`
// with the variables that type whitelists, and the preference and template lists are built from that same catalogue,
// so a sample never names a notification type that does not exist. No variable can carry pay, bank or statutory data.
import type { ResponseSample } from "../response-samples.js";
import { MANDATORY_NOTIFICATION_REASON, isMandatoryNotificationCategory } from "@hrms/shared";
import { renderTemplate } from "../../lib/notify/notification-template.js";
import { getNotificationType, getTemplateDefinition, NOTIFICATION_TYPES, TEMPLATE_TYPES } from "../../lib/notify/notification-types.js";
import { apiError } from "./errors.js";
import { ADDRESS_CHANGE, cuid, PEOPLE, PROFILE_CHANGE, uuid } from "./world.js";

/** An in-app notification as the inbox returns it, rendered from the type's default in-app template. */
const inAppNotice = (type: string, data: Record<string, string>, fields: { key: string; link: string | null; readAt: string | null; createdAt: string }) => {
  const definition = getNotificationType(type)!;
  const text = definition.templates.in_app!;
  return {
    id: uuid(`notification:${fields.key}`),
    type,
    category: definition.category,
    title: renderTemplate(text.subject, data, definition.variables),
    body: renderTemplate(text.body, data, definition.variables),
    link: fields.link,
    readAt: fields.readAt,
    createdAt: fields.createdAt,
  };
};

// Priya's inbox: Aarav's bank change waiting on her, its 50 % reminder, and a document-expiry notice.
const PRIYA_INBOX = [
  inAppNotice("NT-02", { requesterName: "Aarav Sharma", requestType: "profile change", thresholdPercent: "50" }, { key: "priya:nt02", link: `/requests/${PROFILE_CHANGE.requestId}`, readAt: null, createdAt: "2026-12-01T05:20:00.000Z" }),
  inAppNotice("NT-01", { requesterName: "Aarav Sharma", requestType: "profile change" }, { key: "priya:nt01", link: `/requests/${PROFILE_CHANGE.requestId}`, readAt: "2026-11-30T06:02:41.000Z", createdAt: PROFILE_CHANGE.submittedAt }),
  inAppNotice("NT-12", { documentType: "Work visa", employeeName: "Ishita Bose", expiresOn: "28 Nov 2026", daysLeft: "7" }, { key: "priya:nt12", link: `/employees/${PEOPLE.ishita.employeeId}?tab=documents`, readAt: "2026-11-21T09:30:00.000Z", createdAt: "2026-11-21T00:30:00.000Z" }),
];

const AARAV_DECISION = inAppNotice(
  "NT-04",
  { requestType: "profile change", decision: "approved", decidedBy: "Priya Mehta", reason: "" },
  { key: "aarav:nt04", link: `/requests/${ADDRESS_CHANGE.requestId}`, readAt: null, createdAt: ADDRESS_CHANGE.decidedAt },
);

const preferenceItems = (overrides: Record<string, { inApp?: boolean; email?: boolean }> = {}) =>
  NOTIFICATION_TYPES.map((definition) => {
    const hasInApp = definition.channels.includes("in_app");
    const hasEmail = definition.channels.includes("email");
    const choice = { inApp: true, email: true, ...overrides[definition.type] };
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

// Spec 45: Acme keeps quiet hours on (21:00–08:00 IST) with the digest off by default; this user keeps their own
// hours and has turned the digest on for themselves.
const COMPANY_QUIET = { enabled: true, from: "21:00", to: "08:00" };
const userSettings = (own: { mode: "company" | "custom" | "off"; from: string | null; to: string | null; digest: boolean | null }) => ({
  quietHours: { mode: own.mode, from: own.from, to: own.to, company: COMPANY_QUIET },
  digest: { enabled: own.digest ?? false, followsCompany: own.digest === null, companyDefault: false, sendAt: "08:30" },
  timeZone: "Asia/Kolkata",
});

const template = (type: string, channel: "in_app" | "email", override?: { subject: string; body: string }) => {
  const definition = getTemplateDefinition(type)!;
  const fallback = definition.templates[channel]!;
  return {
    type,
    name: definition.name,
    channel,
    description: definition.description,
    category: definition.category,
    deliveryPriority: definition.deliveryPriority,
    immediate: definition.immediate,
    channels: [...definition.channels],
    sampleData: { ...definition.sampleData },
    variables: [...definition.variables],
    subject: override?.subject ?? fallback.subject,
    body: override?.body ?? fallback.body,
    defaultSubject: fallback.subject,
    defaultBody: fallback.body,
    isOverridden: Boolean(override),
  };
};

const NT01_EMAIL_OVERRIDE = {
  subject: "[Acme HR] {{requestType}} request from {{requesterName}} needs your decision",
  body: "{{requesterName}} submitted a {{requestType}} request.\n\nPlease review it in Acme HR within two working days.",
};

const delivery = (fields: {
  key: string;
  status: "queued" | "sent" | "failed" | "dead";
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  createdAt: string;
  type: string;
  title: string;
  to: keyof typeof PEOPLE;
  heldUntil?: string;
  inDigest?: boolean;
}) => ({
  id: uuid(`delivery:${fields.key}`),
  status: fields.status,
  channel: "email",
  attempts: fields.attempts,
  lastError: fields.lastError,
  providerMessageId: fields.status === "sent" ? `<${cuid(`message:${fields.key}`)}@mail.acme-technologies.example>` : null,
  sentAt: fields.sentAt,
  createdAt: fields.createdAt,
  heldUntil: fields.heldUntil ?? null,
  inDigest: fields.inDigest ?? false,
  notification: { id: uuid(`notification:${fields.key}`), type: fields.type, typeName: getNotificationType(fields.type)!.name, title: fields.title },
  recipient: { userId: PEOPLE[fields.to].userId, name: PEOPLE[fields.to].name, email: PEOPLE[fields.to].email },
});

const FAILED_DELIVERY = delivery({
  key: "vikram:nt06", status: "failed", attempts: 5, lastError: "SMTP 550 5.1.1 Mailbox unavailable", sentAt: null, createdAt: "2026-11-20T06:44:31.000Z",
  type: "NT-06", title: "Access change", to: "vikram",
});

export const NOTIFICATION_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "notifications.list": {
    200: {
      examples: {
        hrAdmin: { summary: "An HR Admin's inbox: an approval waiting on them, its reminder, and a document-expiry notice", value: { items: PRIYA_INBOX, nextCursor: null } },
        employee: { summary: "An employee's inbox: the decision on their own request", value: { items: [AARAV_DECISION], nextCursor: null } },
      },
    },
  },
  "notifications.unreadCount": { 200: { example: { count: 1 } } },
  "notifications.readAll": { 200: { example: { updated: 1 } } },
  "notifications.markRead": { 200: { example: { item: { ...PRIYA_INBOX[0]!, readAt: "2026-12-02T05:07:12.000Z" } } } },
  "notifications.getPreferences": {
    200: {
      example: {
        items: preferenceItems({ "NT-12": { email: false } }),
        mandatoryReason: MANDATORY_NOTIFICATION_REASON,
        ...userSettings({ mode: "company", from: null, to: null, digest: null }),
      },
    },
  },
  "notifications.updatePreferences": {
    200: {
      example: {
        items: preferenceItems({ "NT-12": { email: false } }),
        mandatoryReason: MANDATORY_NOTIFICATION_REASON,
        ...userSettings({ mode: "custom", from: "22:00", to: "07:00", digest: true }),
      },
    },
  },

  "notificationDeliveries.list": {
    200: {
      example: {
        items: [
          delivery({
            key: "priya:nt02", status: "sent", attempts: 1, lastError: null, sentAt: "2026-12-01T05:20:04.000Z", createdAt: "2026-12-01T05:20:00.000Z",
            type: "NT-02", title: "profile change request from Aarav Sharma is still waiting", to: "priya",
          }),
          delivery({
            key: "priya:nt02-night", status: "queued", attempts: 0, lastError: null, sentAt: null, createdAt: "2026-12-01T17:00:00.000Z",
            type: "NT-02", title: "profile change request from Aarav Sharma is still waiting", to: "priya", heldUntil: "2026-12-02T02:30:00.000Z",
          }),
          delivery({
            key: "ishita:nt12-digest", status: "queued", attempts: 0, lastError: null, sentAt: null, createdAt: "2026-12-01T00:30:00.000Z",
            type: "NT-12", title: "Work visa expires on 28 Dec 2026", to: "ishita", inDigest: true,
          }),
          FAILED_DELIVERY,
          delivery({
            key: "neha:nt05", status: "dead", attempts: 1, lastError: "The recipient's account is disabled", sentAt: null, createdAt: "2026-10-30T11:46:00.000Z",
            type: "NT-05", title: "Your account: A password reset was requested for your account. Open the link below to choose a new password", to: "neha",
          }),
        ],
        total: 5,
        page: 1,
        pageSize: 25,
      },
    },
  },
  "notificationDeliveries.retry": {
    200: { example: { item: { ...FAILED_DELIVERY, status: "queued" } } },
    409: { examples: { notFailed: { summary: "The delivery is not `failed` (here: already sent)", value: apiError("CONFLICT", "Only a failed delivery can be retried — this one is sent") } } },
  },
  "notificationTemplates.list": {
    200: {
      example: {
        items: TEMPLATE_TYPES.flatMap((definition) =>
          definition.channels.map((channel) => template(definition.type, channel, definition.type === "NT-01" && channel === "email" ? NT01_EMAIL_OVERRIDE : undefined)),
        ),
      },
    },
  },
  "notificationTemplates.save": { 200: { example: { item: template("NT-01", "email", NT01_EMAIL_OVERRIDE) } } },
  "notificationTemplates.reset": { 200: { example: { item: template("NT-01", "email") } } },
  "notificationSettings.get": {
    200: {
      example: {
        settings: { quietHoursEnabled: false, quietFrom: "21:00", quietTo: "08:00", digestDefault: false, digestSendAt: "08:30" },
        timeZone: "Asia/Kolkata",
      },
    },
  },
  "notificationSettings.update": {
    200: {
      example: {
        settings: { quietHoursEnabled: true, quietFrom: "21:00", quietTo: "08:00", digestDefault: false, digestSendAt: "08:30" },
        timeZone: "Asia/Kolkata",
      },
    },
  },
};

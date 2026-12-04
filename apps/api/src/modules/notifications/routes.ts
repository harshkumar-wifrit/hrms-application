import { Router, type RequestHandler } from "express";
import type { ZodType } from "zod";
import {
  deliveryLogQuerySchema,
  notificationListQuerySchema,
  notificationSettingsSchema,
  notificationTemplateInputSchema,
  updateNotificationPreferencesSchema,
  type NotificationReadAllResponse,
  type NotificationUnreadCountResponse,
} from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { withTenant, withTenantSession } from "../../middleware/with-tenant.js";
import * as deliveryService from "./delivery-service.js";
import * as inboxService from "./inbox-service.js";
import * as preferenceService from "./preference-service.js";
import * as settingsService from "./settings-service.js";
import * as templateService from "./template-service.js";

const parseBody = <T>(schema: ZodType<T>, body: unknown): T => {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check the form and try again", field);
  }
  return parsed.data;
};

// ── The signed-in user's own notifications (`/api/notifications`) ────────────────────────────────
// Every route is about the caller's own rows: the user id is the verified session's, never a parameter, so
// there is no permission to hold — `withTenantSession` runs the session and tenant gates and nothing more.

export const notificationsRouter = Router();

// Spec 46: a joiner who has not joined yet still gets their inbox (NT-19 "returned" tells them to fix their joining
// form). Only these four inbox routes; preferences and everything else wait for day one.
const PRE_JOINING_INBOX = { preJoining: "allow" } as const;

notificationsRouter.get(
  "/",
  withTenantSession(async (req, res) => {
    res.status(200).json(await inboxService.listNotifications(req.tenant!.userId, notificationListQuerySchema.parse(req.query)));
  }, PRE_JOINING_INBOX),
);

notificationsRouter.get(
  "/unread-count",
  withTenantSession(async (req, res) => {
    const body: NotificationUnreadCountResponse = { count: await inboxService.countUnread(req.tenant!.userId) };
    res.status(200).json(body);
  }, PRE_JOINING_INBOX),
);

notificationsRouter.post(
  "/read-all",
  withTenantSession(async (req, res) => {
    const body: NotificationReadAllResponse = { updated: await inboxService.markAllRead(req.tenant!.userId) };
    res.status(200).json(body);
  }, PRE_JOINING_INBOX),
);

notificationsRouter.get(
  "/preferences",
  withTenantSession(async (req, res) => {
    res.status(200).json(await preferenceService.getPreferences(req.tenant!.userId));
  }),
);

notificationsRouter.patch(
  "/preferences",
  withTenantSession(async (req, res) => {
    const input = parseBody(updateNotificationPreferencesSchema, req.body);
    res.status(200).json(await preferenceService.updatePreferences(input, { tenantId: req.tenant!.tenantId, userId: req.tenant!.userId }));
  }),
);

notificationsRouter.post(
  "/:id/read",
  withTenantSession(async (req, res) => {
    res.status(200).json({ item: await inboxService.markRead(req.tenant!.userId, String(req.params.id)) });
  }, PRE_JOINING_INBOX),
);

// ── The tenant admin's side (`/api/settings/notification-…`) ─────────────────────────────────────
// The delivery log and the template overrides are company settings: `settings:manage`, no module (Settings stays
// reachable when every subscription has lapsed — the same reason as the rest of /api/settings).

export const notificationAdminRouter = Router();

const adminGuard = (handler: RequestHandler): RequestHandler => withTenant(handler, { permission: "settings:manage" });

const context = (req: Parameters<RequestHandler>[0]) => ({ tenantId: req.tenant!.tenantId, actorUserId: req.tenant!.userId });

notificationAdminRouter.get(
  "/notification-deliveries",
  adminGuard(async (req, res) => {
    res.status(200).json(await deliveryService.listDeliveries(deliveryLogQuerySchema.parse(req.query)));
  }),
);

notificationAdminRouter.post(
  "/notification-deliveries/:id/retry",
  adminGuard(async (req, res) => {
    res.status(200).json({ item: await deliveryService.retryDelivery(String(req.params.id), context(req)) });
  }),
);

// Spec 45: the company's quiet hours and digest settings.
notificationAdminRouter.get(
  "/notification-settings",
  adminGuard(async (req, res) => {
    res.status(200).json(await settingsService.getNotificationSettings(req.tenant!.tenantId));
  }),
);

notificationAdminRouter.put(
  "/notification-settings",
  adminGuard(async (req, res) => {
    const input = parseBody(notificationSettingsSchema, req.body);
    res.status(200).json(await settingsService.updateNotificationSettings(input, context(req)));
  }),
);

notificationAdminRouter.get(
  "/notification-templates",
  adminGuard(async (_req, res) => {
    res.status(200).json(await templateService.listTemplates());
  }),
);

notificationAdminRouter.put(
  "/notification-templates/:type/:channel",
  adminGuard(async (req, res) => {
    const input = parseBody(notificationTemplateInputSchema, req.body);
    res.status(200).json({ item: await templateService.saveTemplate(String(req.params.type), String(req.params.channel), input, context(req)) });
  }),
);

notificationAdminRouter.delete(
  "/notification-templates/:type/:channel",
  adminGuard(async (req, res) => {
    res.status(200).json({ item: await templateService.resetTemplate(String(req.params.type), String(req.params.channel), context(req)) });
  }),
);

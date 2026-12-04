// Tenant template overrides (spec 30, NTF-001 `[Config]`). Defaults live in code (`notification-types.ts`); a tenant
// may replace the subject/body of any type on any channel that type has. Saving checks the text against the type's
// variable whitelist, so an override can never name a variable the type does not allow — which is also how "no salary
// figures in email" holds for text an admin wrote.
//
// Spec 45: the editor screen (Settings → Notifications → Templates) uses these routes unchanged. The list now carries
// each type's category, delivery priority, channels and sample values for the live preview, and includes the daily
// digest's email. Saving also refuses markup (tags, script URLs): notices and emails are plain text.
import {
  type NotificationChannel,
  type NotificationTemplateInput,
  type NotificationTemplateItem,
  type NotificationTemplatesResponse,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { containsMarkup } from "@hrms/shared";
import { disallowedVariables, unbalancedSections } from "../../lib/notify/notification-template.js";
import { TEMPLATE_TYPES, getTemplateDefinition, type NotificationTypeDefinition } from "../../lib/notify/notification-types.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";

export type TemplateContext = { tenantId: string; actorUserId: string };

type OverrideRow = { type: string; channel: string; subject: string; body: string };

const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

const toItem = (definition: NotificationTypeDefinition, channel: NotificationChannel, override: OverrideRow | undefined): NotificationTemplateItem => {
  const fallback = definition.templates[channel]!;
  return {
    type: definition.type,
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

export const listTemplates = async (): Promise<NotificationTemplatesResponse> => {
  const overrides = await tenantPrisma.notificationTemplateOverride.findMany();
  const items = TEMPLATE_TYPES.flatMap((definition) =>
    definition.channels.map((channel) =>
      toItem(definition, channel, overrides.find((row) => row.type === definition.type && row.channel === channel)),
    ),
  );
  return { items };
};

/** The type and channel a route names, or a 404 — the same answer for a type that does not exist and one with no such channel. */
const resolveTarget = (type: string, channel: string): { definition: NotificationTypeDefinition; channel: NotificationChannel } => {
  const definition = getTemplateDefinition(type);
  if (!definition || !(definition.channels as readonly string[]).includes(channel)) {
    throw new AppError(404, "NOT_FOUND", "Notification template not found");
  }
  return { definition, channel: channel as NotificationChannel };
};

/** Throws a field error for text that uses a variable the type does not whitelist, or opens a section it never closes. */
export const assertTemplateAllowed = (definition: Pick<NotificationTypeDefinition, "type" | "variables">, input: NotificationTemplateInput): void => {
  for (const field of ["subject", "body"] as const) {
    const stray = disallowedVariables(input[field], definition.variables);
    if (stray.length > 0) {
      throw new AppError(
        400,
        "VALIDATION_ERROR",
        `${stray.map((name) => `{{${name}}}`).join(", ")} is not available for ${definition.type}. You can use: ${definition.variables.map((name) => `{{${name}}}`).join(", ")}`,
        field,
      );
    }
    if (containsMarkup(input[field])) {
      throw new AppError(400, "VALIDATION_ERROR", "Notifications are plain text — remove the HTML tags or script links", field);
    }
    const unbalanced = unbalancedSections(input[field]);
    if (unbalanced.length > 0) {
      throw new AppError(400, "VALIDATION_ERROR", `The section ${unbalanced.map((name) => `{{#${name}}}`).join(", ")} is opened but not closed`, field);
    }
  }
};

export const saveTemplate = async (
  type: string,
  channelName: string,
  input: NotificationTemplateInput,
  ctx: TemplateContext,
): Promise<NotificationTemplateItem> => {
  const { definition, channel } = resolveTarget(type, channelName);
  assertTemplateAllowed(definition, input);

  const write = () =>
    tenantTransaction(async (tx) => {
      const existing = await tx.notificationTemplateOverride.findFirst({ where: { type, channel } });
      const current = existing ?? { subject: definition.templates[channel]!.subject, body: definition.templates[channel]!.body };

      const diff: AuditDiff = {};
      if (current.subject !== input.subject) diff.subject = { from: current.subject, to: input.subject };
      if (current.body !== input.body) diff.body = { from: current.body, to: input.body };

      // Saving the default text unchanged, or the same override again: nothing to store, nothing to record.
      if (Object.keys(diff).length === 0) return toItem(definition, channel, existing ?? undefined);

      const saved = existing
        ? await tx.notificationTemplateOverride.update({ where: { id: existing.id }, data: { subject: input.subject, body: input.body, updatedBy: ctx.actorUserId } })
        : await tx.notificationTemplateOverride.create({
            data: { tenantId: ctx.tenantId, type, channel, subject: input.subject, body: input.body, updatedBy: ctx.actorUserId },
          });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "notification_template.update",
        recordType: "NotificationTemplateOverride",
        recordId: `${type}:${channel}`,
        diff,
      });
      return toItem(definition, channel, saved);
    });

  // Two saves at once for a template with no override yet: the unique index lets one create it, and the other,
  // run again, finds it and updates it.
  try {
    return await write();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
  try {
    return await write();
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(409, "CONFLICT", "This template was changed at the same time — reload and try again");
    throw err;
  }
};

/** Back to the default text. Resetting a template that was never overridden changes nothing. */
export const resetTemplate = async (type: string, channelName: string, ctx: TemplateContext): Promise<NotificationTemplateItem> => {
  const { definition, channel } = resolveTarget(type, channelName);

  return tenantTransaction(async (tx) => {
    const existing = await tx.notificationTemplateOverride.findFirst({ where: { type, channel } });
    // `deleteMany`: two resets at once both find the row, and only the one that deletes it records the change.
    const removed = existing ? await tx.notificationTemplateOverride.deleteMany({ where: { id: existing.id } }) : { count: 0 };
    if (existing && removed.count > 0) {
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "notification_template.reset",
        recordType: "NotificationTemplateOverride",
        recordId: `${type}:${channel}`,
        diff: {
          subject: { from: existing.subject, to: definition.templates[channel]!.subject },
          body: { from: existing.body, to: definition.templates[channel]!.body },
        },
      });
    }
    return toItem(definition, channel, undefined);
  });
};

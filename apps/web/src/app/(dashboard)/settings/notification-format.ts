// Spec 45 — pure helpers for Settings → Notifications: priority labels, the template editor's live preview and checks,
// and inserting a variable at the cursor. The preview uses the SAME renderer as the server (`@hrms/shared`), and the
// checks mirror the server's (`template-service.ts`), which still decides on save.
import {
  containsMarkup,
  disallowedVariables,
  notificationTemplateInputSchema,
  renderTemplate,
  toSingleLine,
  unbalancedSections,
  type DeliveryPriority,
  type NotificationChannel,
} from "@hrms/shared";

export const PRIORITY_LABELS: Record<DeliveryPriority, string> = { urgent: "Urgent", normal: "Normal", low: "Low" };

export const CHANNEL_LABELS: Record<NotificationChannel, string> = { in_app: "In-app", email: "Email" };

const VARIABLE_LABELS: Record<string, string> = {
  requesterName: "Employee name",
  requestType: "Request type",
  approverName: "Approver name",
  employeeName: "Employee name",
  userName: "Employee name",
  joiningDate: "Joining date",
  dueDate: "Due date",
  expiresOn: "Expiry date",
  decidedBy: "Decision maker",
  actorName: "Changed by",
  linkId: "One-time link reference",
};

/** Fallback also labels new variables from the registry. */
export const variableLabel = (name: string): string =>
  VARIABLE_LABELS[name] ?? name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (letter) => letter.toUpperCase());

/** What a priority means for the email, in one line. */
export const priorityHint = (priority: DeliveryPriority, immediate: boolean): string => {
  if (priority === "urgent") return "Always sent at once — never held or put in a digest.";
  if (immediate) return "Sent at once, even in quiet hours — never put in a digest.";
  if (priority === "low") return "Held during quiet hours, or sent in the daily digest for people who use it.";
  return "Held during quiet hours, then sent.";
};

export const priorityLabel = (priority: DeliveryPriority, immediate: boolean): string =>
  priority === "normal" && immediate ? "Normal · immediate" : PRIORITY_LABELS[priority];

export type TemplateErrors = { subject?: string; body?: string };

const tokens = (names: readonly string[]): string => names.map((name) => `{{${name}}}`).join(", ");

/** The same refusals the server makes, so the editor can show them before saving. Empty when the text can be saved. */
export const checkTemplate = (input: { subject: string; body: string }, type: string, variables: readonly string[]): TemplateErrors => {
  const errors: TemplateErrors = {};
  const parsed = notificationTemplateInputSchema.safeParse(input);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if ((field === "subject" || field === "body") && !errors[field]) errors[field] = issue.message;
    }
  }
  for (const field of ["subject", "body"] as const) {
    if (errors[field]) continue;
    const text = input[field];
    const stray = disallowedVariables(text, variables);
    if (stray.length > 0) {
      errors[field] = `${tokens(stray)} is not available for ${type}. You can use: ${tokens(variables)}`;
    } else if (containsMarkup(text)) {
      errors[field] = "Notifications are plain text — remove the HTML tags or script links";
    } else {
      const open = unbalancedSections(text);
      if (open.length > 0) errors[field] = `The section ${open.map((name) => `{{#${name}}}`).join(", ")} is opened but not closed`;
    }
  }
  return errors;
};

/** The preview, rendered exactly as the server renders it (`renderText` + `buildEmail`). */
export const renderPreview = (
  input: { subject: string; body: string },
  channel: NotificationChannel,
  sampleData: Readonly<Record<string, string>>,
  variables: readonly string[],
  portalOrigin: string,
): { subject: string; body: string } => {
  const subject = toSingleLine(renderTemplate(input.subject, sampleData, variables));
  const body = renderTemplate(input.body, sampleData, variables).trim();
  return channel === "email" ? { subject, body: `${body}\n\nOpen in the portal: ${portalOrigin}/notifications` } : { subject, body };
};

/** `text` with `{{name}}` put in place of the selection; returns the text and where the cursor goes after it. */
export const insertVariable = (text: string, selectionStart: number, selectionEnd: number, name: string): { text: string; cursor: number } => {
  const start = Math.max(0, Math.min(selectionStart, text.length));
  const end = Math.max(start, Math.min(selectionEnd, text.length));
  const token = `{{${name}}}`;
  return { text: `${text.slice(0, start)}${token}${text.slice(end)}`, cursor: start + token.length };
};

/** "HH:MM" for an `<input type="time">`, or the value unchanged when it is already one. */
export const isTimeOfDay = (value: string): boolean => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

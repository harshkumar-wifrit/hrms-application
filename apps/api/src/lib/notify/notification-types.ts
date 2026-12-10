// The notification catalogue (spec 30, PRD §16) — the one place a notification type is defined: who owns it, its
// category, its default channels, the variables its templates may use, its default text, and the rule for when
// it must NOT be sent. The PRD §16 table is generated from this list, and only these types exist: a later
// module adds its own entry here with its own spec; nothing is pre-created for modules that are not built.
//
// "No salary figures in email" is enforced here, by construction: a type cannot be defined with a variable that
// names pay, bank or statutory data (`assertVariablesAreSafe`), so no template — default or tenant override —
// can ever carry one. Email bodies get a link to the secure portal instead (`buildEmail`).
import {
  DELIVERY_PRIORITIES,
  FIELD_GROUPS,
  isMandatoryNotificationCategory,
  type DeliveryPriority,
  type NotificationCategory,
  type NotificationChannel,
} from "@hrms/shared";
import { protectedFieldNames } from "../field-protection/field-protection-registry.js";
import { disallowedVariables, renderTemplate, toSingleLine, unbalancedSections, type TemplateData } from "./notification-template.js";

export type NotificationText = { subject: string; body: string };

export type NotificationTypeDefinition = {
  /** `NT-01` … — the PRD §16 id, and the key stored on every notification. */
  type: string;
  name: string;
  description: string;
  /** The area that raises it — the module or spec that calls `notify()`. */
  owner: string;
  category: NotificationCategory;
  /** Where it goes by default. A type without `in_app` (NT-05) is email only. */
  channels: readonly NotificationChannel[];
  /** The only variables its templates may use. */
  variables: readonly string[];
  /** In-app: `subject` is the title. Email: `subject` is the subject line. */
  templates: { in_app?: NotificationText; email?: NotificationText };
  /** PRD §16 "timing and rule": the condition under which the caller must not send it. Documentation the tests keep honest. */
  doNotSendWhen: string;
  /**
   * PRD §16 "Priority" column — the requirement's BUILD priority (P0 = Phase 1 must-have). It is not a delivery rule:
   * quiet hours and the digest read `deliveryPriority` and `immediate` below (spec 45).
   */
  // PRD §16 build priority. P2 is used by NT-08; NT-19 is P1 by a recorded deviation (decision 46-9).
  priority: "P0" | "P1" | "P2";
  /**
   * Spec 45: how urgently the EMAIL must go. `urgent` (security, escalations) is never held by quiet hours or digested;
   * `normal` waits for the end of quiet hours unless `immediate`; `low` may also go into the daily digest. Set here,
   * in code: a tenant can edit the text but never the priority.
   */
  deliveryPriority: DeliveryPriority;
  /**
   * PRD §16 timing "Immediately" for a business reason (NT-01, NT-04, NT-24) rather than a security one: the email
   * goes at once even in quiet hours, and is never digested. Kept apart from `urgent` on purpose (spec 45 decision).
   */
  immediate: boolean;
  /** One made-up value per variable, for the template editor's preview. Never real data. */
  sampleData: Readonly<Record<string, string>>;
};

// Words that mark a variable as pay, bank or statutory data. The check splits a name into words
// (`netPay` → net, pay; `bank_account` → bank, account) so `company` does not trip on `pan`.
const FORBIDDEN_WORDS = new Set([
  "salary", "salaries", "ctc", "wage", "wages", "pay", "payslip", "netpay", "gross", "amount", "bonus", "compensation", "deduction",
  "deductions", "bank", "account", "ifsc", "iban", "pan", "aadhaar", "aadhar", "statutory", "medical", "disciplinary", "pf", "esi", "tds",
]);

const wordsOf = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-\s]+/g, " ")
    .toLowerCase()
    .split(" ")
    .filter(Boolean);

/** Why a variable name may not appear in any notification, or null if it may. */
export const forbiddenVariableReason = (name: string): string | null => {
  if (protectedFieldNames().has(name)) return `'${name}' is a protected field`;
  if ((FIELD_GROUPS as readonly string[]).includes(name)) return `'${name}' is a protected field group`;
  const word = wordsOf(name).find((candidate) => FORBIDDEN_WORDS.has(candidate));
  return word ? `'${name}' looks like pay, bank or statutory data ('${word}')` : null;
};

/** Throws on the first whitelisted variable that names protected data. Run for every definition at load. */
export const assertVariablesAreSafe = (definition: Pick<NotificationTypeDefinition, "type" | "variables">): void => {
  for (const variable of definition.variables) {
    const reason = forbiddenVariableReason(variable);
    if (reason) {
      throw new Error(`Notification ${definition.type} may not use the variable ${reason} — email and notices never carry salary or bank data`);
    }
  }
};

/** Throws if a type is malformed: an unsafe variable, a template using a variable it does not whitelist, or no template for a channel. */
export const validateNotificationType = (definition: NotificationTypeDefinition): void => {
  assertVariablesAreSafe(definition);

  for (const channel of definition.channels) {
    const text = definition.templates[channel];
    if (!text) throw new Error(`Notification ${definition.type} lists the ${channel} channel but has no ${channel} template`);
    for (const part of [text.subject, text.body]) {
      const stray = disallowedVariables(part, definition.variables);
      if (stray.length > 0) throw new Error(`Notification ${definition.type}'s ${channel} template uses ${stray.join(", ")}, which it does not whitelist`);
      const unbalanced = unbalancedSections(part);
      if (unbalanced.length > 0) throw new Error(`Notification ${definition.type}'s ${channel} template has an unclosed section: ${unbalanced.join(", ")}`);
    }
  }
  if (definition.channels.length === 0) throw new Error(`Notification ${definition.type} has no channel`);
  if (definition.doNotSendWhen.trim() === "") throw new Error(`Notification ${definition.type} must say when it is not sent`);

  // Spec 45: a type cannot exist without a delivery priority (a JavaScript caller or a cast is what this catches).
  if (!(DELIVERY_PRIORITIES as readonly string[]).includes(definition.deliveryPriority as string)) {
    throw new Error(`Notification ${definition.type} must declare a delivery priority: ${DELIVERY_PRIORITIES.join(", ")}`);
  }
  if (typeof definition.immediate !== "boolean") throw new Error(`Notification ${definition.type} must say whether it is immediate`);
  if (definition.immediate && definition.deliveryPriority === "low") {
    throw new Error(`Notification ${definition.type} cannot be both low priority and immediate`);
  }
  const sampleKeys = Object.keys(definition.sampleData ?? {}).sort();
  if (sampleKeys.join(",") !== [...definition.variables].sort().join(",")) {
    throw new Error(`Notification ${definition.type} needs exactly one sample value per variable (${definition.variables.join(", ")})`);
  }
  for (const [key, value] of Object.entries(definition.sampleData)) {
    if (typeof value !== "string" || value.trim() === "") throw new Error(`Notification ${definition.type}'s sample for ${key} is empty`);
  }
};

const define = (definitions: NotificationTypeDefinition[]): readonly NotificationTypeDefinition[] => {
  const seen = new Set<string>();
  for (const definition of definitions) {
    if (seen.has(definition.type)) throw new Error(`Notification type ${definition.type} is defined twice`);
    seen.add(definition.type);
    validateNotificationType(definition);
  }
  return definitions;
};

export const NOTIFICATION_TYPES = define([
  {
    type: "NT-07", name: "Missing attendance punch", description: "The previous day's attendance needs your attention.",
    owner: "Attendance (spec 53)", category: "general", channels: ["in_app"], variables: ["attendanceDate"],
    templates: { in_app: { subject: "Review your attendance", body: "Your attendance for {{attendanceDate}} needs attention. Open the day to request a correction if needed." } },
    doNotSendWhen: "The day has no missing punch, short hours or unexplained absence, or this employee already received this date's notice.",
    priority: "P1", deliveryPriority: "normal", immediate: false, sampleData: { attendanceDate: "3 November 2026" },
  },
  {
    type: "NT-09", name: "Attendance lock reminder", description: "A manager has open attendance items before a planned lock.",
    owner: "Attendance (spec 56)", category: "general", channels: ["in_app", "email"], variables: ["periodEnd", "daysLeft", "openCount"],
    templates: { in_app: { subject: "Attendance lock in {{daysLeft}} days", body: "The period ending {{periodEnd}} has {{openCount}} attendance items for your review." },
      email: { subject: "Attendance review before period lock", body: "The period ending {{periodEnd}} has {{openCount}} attendance items for your review. Open the portal to resolve them." } },
    doNotSendWhen: "The manager has no authorized open items, or already received this period's reminder for the same lead day.",
    priority: "P1", deliveryPriority: "normal", immediate: false, sampleData: { periodEnd: "30 November 2026", daysLeft: "3", openCount: "4" },
  },
  {
    type: "NT-08", name: "Regularization limit approaching", description: "An employee is close to their attendance request cap.",
    owner: "Attendance (spec 54)", category: "general", channels: ["in_app"], variables: ["remaining"],
    templates: { in_app: { subject: "Attendance requests remaining", body: "You have {{remaining}} regularization request left in this attendance period." } },
    doNotSendWhen: "More than one request remains, the cap is exhausted, or the employee was already notified for this period.",
    priority: "P2", deliveryPriority: "normal", immediate: false, sampleData: { remaining: "1" },
  },
  {
    type: "ATTENDANCE-AUTO-CLOCK-OUT", name: "Automatic clock out — review required",
    description: "An employee's open attendance session was closed automatically at the configured deadline and needs review.",
    owner: "Attendance (automatic clock out)", category: "general", channels: ["in_app", "email"],
    variables: ["employeeName", "employeeCode", "attendanceDate", "shiftName", "clockInTime", "shiftEndTime", "autoClockOutTime", "reason"],
    templates: {
      in_app: { subject: "Automatic Clock Out — Review Required",
        body: "{{employeeName}} ({{employeeCode}}) · {{attendanceDate}} · {{shiftName}}. Clock in {{clockInTime}}; shift ended {{shiftEndTime}}; closed automatically at {{autoClockOutTime}}. {{reason}} The closure time is not confirmed working time — review the actual departure." },
      email: { subject: "Automatic Clock Out — Review Required: {{employeeName}} ({{employeeCode}})",
        body: "{{employeeName}} ({{employeeCode}}) did not clock out on {{attendanceDate}} ({{shiftName}}). Clock in: {{clockInTime}}. Scheduled shift end: {{shiftEndTime}}. Closed automatically at: {{autoClockOutTime}}. Reason: {{reason}} The closure time is not confirmed working time. Open the portal to review the attendance." },
    },
    doNotSendWhen: "The employee clocked out before the deadline, the session was already closed, the day is in a locked period or corrected by HR, or the recipient cannot review this employee's attendance at company, entity or branch level.",
    priority: "P1", deliveryPriority: "normal", immediate: true,
    sampleData: { employeeName: "Aarav Sharma", employeeCode: "EMP-0101", attendanceDate: "10 December 2026", shiftName: "Night Shift",
      clockInTime: "10 Dec 2026, 6:02 pm", shiftEndTime: "11 Dec 2026, 5:00 am", autoClockOutTime: "11 Dec 2026, 9:00 am", reason: "No clock-out was recorded before the automatic clock-out deadline." },
  },
  {
    type: "ATTENDANCE-AUTO-CLOCK-OUT-SELF", name: "You were clocked out automatically",
    description: "Tells the employee that their attendance was closed automatically and will be reviewed.",
    owner: "Attendance (automatic clock out)", category: "general", channels: ["in_app"], variables: ["attendanceDate", "autoClockOutTime"],
    templates: { in_app: { subject: "You were clocked out automatically",
      body: "No clock-out was recorded for {{attendanceDate}}, so your attendance was closed at {{autoClockOutTime}} and is pending HR review. If your departure time was different, request a correction from Attendance History." } },
    doNotSendWhen: "The employee clocked out themselves, or the session was not closed by the system.",
    priority: "P1", deliveryPriority: "normal", immediate: false, sampleData: { attendanceDate: "10 December 2026", autoClockOutTime: "11 Dec 2026, 9:00 am" },
  },
  {
    type: "NT-21",
    name: "Resignation submitted",
    description: "An employee submitted a resignation for manager and HR review.",
    owner: "Resignations (spec 47)",
    category: "approval",
    channels: ["in_app", "email"],
    variables: ["employeeName"],
    templates: {
      in_app: { subject: "Resignation submitted", body: "{{employeeName}} submitted a resignation. Open the request to review it." },
      email: { subject: "Resignation submitted by {{employeeName}}", body: "{{employeeName}} submitted a resignation. Open the portal to review it." },
    },
    doNotSendWhen: "The recipient already received NT-01 as the first approver, or is the employee who submitted it.",
    priority: "P1",
    deliveryPriority: "normal",
    immediate: true,
    sampleData: { employeeName: "Aarav Sharma" },
  },
  {
    type: "NT-21-WITHDRAWN",
    name: "Resignation withdrawn",
    description: "An employee withdrew an open resignation.",
    owner: "Resignations (spec 47)",
    category: "approval",
    channels: ["in_app", "email"],
    variables: ["employeeName"],
    templates: {
      in_app: { subject: "Resignation withdrawn", body: "{{employeeName}} withdrew their resignation request." },
      email: { subject: "Resignation withdrawn by {{employeeName}}", body: "{{employeeName}} withdrew their resignation request. Open the portal for the history." },
    },
    doNotSendWhen: "The recipient is the employee who withdrew it or is not an authorized manager or HR recipient.",
    priority: "P1", deliveryPriority: "normal", immediate: true,
    sampleData: { employeeName: "Aarav Sharma" },
  },
  {
    type: "NT-01",
    name: "Request submitted",
    description: "A leave, expense, regularization or resignation request is waiting for your decision.",
    owner: "Approvals (specs 37, 38)",
    category: "approval",
    channels: ["in_app", "email"],
    variables: ["requesterName", "requestType"],
    templates: {
      in_app: {
        subject: "{{requestType}} request from {{requesterName}}",
        body: "{{requesterName}} submitted a {{requestType}} request that needs your decision.",
      },
      email: {
        subject: "Action needed: {{requestType}} request from {{requesterName}}",
        body: "{{requesterName}} submitted a {{requestType}} request that is waiting for your decision.\n\nOpen it in the portal to review the details.",
      },
    },
    doNotSendWhen: "The approver is the requester, or the request was approved automatically.",
    priority: "P0",
    deliveryPriority: "normal",
    immediate: true,
    sampleData: { requesterName: "Aarav Sharma", requestType: "leave" },
  },
  {
    type: "NT-02",
    name: "Approval pending",
    description: "A request you have not acted on has used half, then 90 percent, of its time limit.",
    owner: "Approvals (spec 38)",
    category: "approval",
    channels: ["in_app", "email"],
    variables: ["requesterName", "requestType", "thresholdPercent"],
    templates: {
      in_app: {
        subject: "{{requestType}} request from {{requesterName}} is still waiting",
        body: "{{thresholdPercent}} percent of the time to decide on {{requesterName}}'s {{requestType}} request has passed.",
      },
      email: {
        subject: "Reminder: {{requestType}} request from {{requesterName}} is still waiting",
        body: "{{thresholdPercent}} percent of the time to decide on {{requesterName}}'s {{requestType}} request has passed.\n\nOpen it in the portal to decide.",
      },
    },
    doNotSendWhen: "The request has already been acted on, or this threshold was already notified.",
    priority: "P0",
    deliveryPriority: "normal",
    immediate: false,
    sampleData: { requesterName: "Aarav Sharma", requestType: "leave", thresholdPercent: "50" },
  },
  {
    type: "NT-03",
    name: "Approval time limit breached",
    description: "A request was not decided in time and has moved to you.",
    owner: "Approvals (spec 38)",
    category: "approval",
    channels: ["in_app", "email"],
    variables: ["requesterName", "requestType", "approverName"],
    templates: {
      in_app: {
        subject: "{{requestType}} request from {{requesterName}} was not decided in time",
        body: "{{approverName}} did not decide on {{requesterName}}'s {{requestType}} request in time. It has moved to you.",
      },
      email: {
        subject: "Escalated: {{requestType}} request from {{requesterName}}",
        body: "{{approverName}} did not decide on {{requesterName}}'s {{requestType}} request in time, so it has moved to you.\n\nOpen it in the portal to decide.",
      },
    },
    doNotSendWhen: "This escalation was already notified, or the request has been acted on.",
    priority: "P0",
    deliveryPriority: "urgent",
    immediate: false,
    sampleData: { requesterName: "Aarav Sharma", requestType: "leave", approverName: "Rohan Gupta" },
  },
  {
    type: "NT-04",
    name: "Decision made",
    description: "Your request was approved or rejected.",
    owner: "Approvals (spec 37)",
    category: "approval",
    channels: ["in_app", "email"],
    variables: ["requestType", "decision", "decidedBy", "reason"],
    templates: {
      in_app: {
        subject: "Your {{requestType}} request was {{decision}}",
        body: "{{decidedBy}} {{decision}} your {{requestType}} request.{{#reason}} Reason: {{reason}}{{/reason}}",
      },
      email: {
        subject: "Your {{requestType}} request was {{decision}}",
        body: "{{decidedBy}} {{decision}} your {{requestType}} request.{{#reason}}\n\nReason: {{reason}}{{/reason}}\n\nOpen it in the portal for the details.",
      },
    },
    doNotSendWhen: "The request was withdrawn by the requester.",
    priority: "P0",
    deliveryPriority: "normal",
    immediate: true,
    sampleData: { requestType: "leave", decision: "approved", decidedBy: "Priya Mehta", reason: "Enjoy the break" },
  },
  {
    type: "NT-05",
    name: "Account created or password reset",
    description: "Your account was created, or your password was reset.",
    owner: "Authentication (spec 31)",
    category: "security",
    channels: ["email"],
    // `linkId` names the one-time link row (spec 31). It is not the link: the email job rebuilds the URL from it and a
    // server secret when the message is composed, so no token is ever stored with the notice.
    variables: ["userName", "event", "expiresIn", "linkId"],
    templates: {
      email: {
        subject: "Your account: {{event}}",
        body: "Hello {{userName}},\n\n{{event}}.{{#expiresIn}} The link in this message expires in {{expiresIn}}.{{/expiresIn}}\n\nIf you did not expect this, contact your administrator.",
      },
    },
    doNotSendWhen: "Never suppressed: a mandatory security notice. The one-time link is never stored with the notice (see linkId).",
    priority: "P0",
    deliveryPriority: "urgent",
    immediate: true,
    sampleData: { userName: "Aarav Sharma", event: "A password reset was requested for your account", expiresIn: "1 hour", linkId: "cm4sample0link0000000000x" },
  },
  {
    type: "NT-06",
    name: "Role or permission changed",
    description: "Someone's role or permissions were changed — sent to them and to the admin who changed them.",
    owner: "Role administration (specs 26, 32)",
    category: "security",
    channels: ["in_app", "email"],
    variables: ["changeSummary", "actorName"],
    templates: {
      in_app: {
        subject: "Access change",
        body: "{{changeSummary}}{{#actorName}} Changed by {{actorName}}.{{/actorName}}",
      },
      email: {
        subject: "Access change on your account",
        body: "{{changeSummary}}{{#actorName}} Changed by {{actorName}}.{{/actorName}}\n\nIf this is not what you expected, contact your administrator.",
      },
    },
    doNotSendWhen: "Never suppressed: a mandatory security notice.",
    priority: "P0",
    deliveryPriority: "urgent",
    immediate: true,
    sampleData: { changeSummary: "You were given the HR Executive role.", actorName: "Priya Mehta" },
  },
  {
    type: "NT-12",
    name: "Document expiring",
    description: "An ID, certificate or visa on an employee's record expires soon — sent to the employee and to HR.",
    owner: "Documents (spec 36)",
    category: "general",
    channels: ["in_app", "email"],
    variables: ["documentType", "employeeName", "expiresOn", "daysLeft"],
    templates: {
      in_app: {
        subject: "{{documentType}} expires on {{expiresOn}}",
        body: "{{employeeName}}'s {{documentType}} expires on {{expiresOn}}, in {{daysLeft}} days. Upload the renewed document before then.",
      },
      email: {
        subject: "{{documentType}} for {{employeeName}} expires on {{expiresOn}}",
        body: "{{employeeName}}'s {{documentType}} expires on {{expiresOn}}, in {{daysLeft}} days.\n\nUpload the renewed document in the portal before then.",
      },
    },
    doNotSendWhen:
      "This lead time was already sent for the document, a renewed document of the same type has been uploaded, the document was removed, or the employee has exited. The employee is not told about a type they cannot see.",
    priority: "P1",
    deliveryPriority: "low",
    immediate: false,
    sampleData: { documentType: "Work visa", employeeName: "Ishita Bose", expiresOn: "28 Dec 2026", daysLeft: "15" },
  },
  {
    type: "NT-24",
    name: "Integration or import failure",
    description: "Something the system sends or imports for your company failed.",
    owner: "Notifications, approvals, imports (specs 30, 37, 41)",
    category: "general",
    channels: ["in_app", "email"],
    variables: ["source", "errorSummary"],
    templates: {
      in_app: {
        subject: "{{source}} failed",
        body: "{{source}} failed: {{errorSummary}}",
      },
      email: {
        subject: "{{source}} failed",
        body: "{{source}} failed.\n\nWhat went wrong: {{errorSummary}}\n\nOpen it in the portal to see the details.",
      },
    },
    doNotSendWhen: "It would report the failure of an NT-24 email itself (that would never end).",
    priority: "P1",
    deliveryPriority: "normal",
    immediate: true,
    sampleData: { source: "Employee import", errorSummary: "3 rows name a department that does not exist" },
  },
  // NT-19 (spec 46): onboarding task assigned or overdue, plus the two other notices ONB-002 "reminders" and ONB-001
  // "returned" need. PRD §16 lists NT-19 as P2; spec 46 builds it with ONB-002 (P1) — a deviation awaiting owner
  // sign-off (decision 46-9). Four codes because each message has its own delivery priority (spec 45 §Notes:
  // assignment normal, overdue reminder low). None carries a protected value or HR's free-text reason.
  {
    type: "NT-19",
    name: "Onboarding task assigned",
    description: "A joining confirmation gave you an onboarding task for a new joiner.",
    owner: "Onboarding (spec 46)",
    category: "general",
    channels: ["in_app", "email"],
    variables: ["taskTitle", "employeeName", "dueDate"],
    templates: {
      in_app: { subject: "New task: {{taskTitle}}", body: "{{taskTitle}} for {{employeeName}}, due {{dueDate}}." },
      email: {
        subject: "New onboarding task: {{taskTitle}}",
        body: "You have a new onboarding task: {{taskTitle}} for {{employeeName}}.\n\nIt is due on {{dueDate}}. Open My tasks in the portal to complete it.",
      },
    },
    doNotSendWhen: "The task was already created by an earlier confirmation of the same joining (the bundle is created once).",
    priority: "P1",
    deliveryPriority: "normal",
    immediate: false,
    sampleData: { taskTitle: "Prepare laptop", employeeName: "Ishita Bose", dueDate: "7 Dec 2026" },
  },
  {
    type: "NT-19-DUE",
    name: "Onboarding task due soon",
    description: "An open onboarding task reaches its reminder lead time.",
    owner: "Onboarding (spec 46)",
    category: "general",
    channels: ["in_app", "email"],
    variables: ["taskTitle", "employeeName", "dueDate"],
    templates: {
      in_app: { subject: "Due {{dueDate}}: {{taskTitle}}", body: "{{taskTitle}} for {{employeeName}} is due on {{dueDate}}." },
      email: {
        subject: "Reminder: {{taskTitle}} is due {{dueDate}}",
        body: "{{taskTitle}} for {{employeeName}} is due on {{dueDate}}.\n\nOpen My tasks in the portal to complete it.",
      },
    },
    doNotSendWhen: "This task's reminder was already sent, the task is done or cancelled, or it has no reminder lead time.",
    priority: "P1",
    deliveryPriority: "low",
    immediate: false,
    sampleData: { taskTitle: "Prepare laptop", employeeName: "Ishita Bose", dueDate: "7 Dec 2026" },
  },
  {
    type: "NT-19-OVERDUE",
    name: "Onboarding task overdue",
    description: "An onboarding task passed its due date — sent to its owners and to HR.",
    owner: "Onboarding (spec 46)",
    category: "general",
    channels: ["in_app", "email"],
    variables: ["taskTitle", "employeeName", "dueDate"],
    templates: {
      in_app: { subject: "Overdue: {{taskTitle}}", body: "{{taskTitle}} for {{employeeName}} was due on {{dueDate}} and is still open." },
      email: {
        subject: "Overdue onboarding task: {{taskTitle}}",
        body: "{{taskTitle}} for {{employeeName}} was due on {{dueDate}} and is still open.\n\nOpen it in the portal to complete or follow it up.",
      },
    },
    doNotSendWhen: "This task's overdue notice was already sent (once per task), or the task is done or cancelled.",
    priority: "P1",
    deliveryPriority: "low",
    immediate: false,
    sampleData: { taskTitle: "Prepare laptop", employeeName: "Ishita Bose", dueDate: "7 Dec 2026" },
  },
  {
    type: "NT-19-RETURNED",
    name: "Joining form item returned",
    description: "HR returned part of your joining form for a correction.",
    owner: "Onboarding (spec 46)",
    category: "general",
    channels: ["in_app", "email"],
    variables: ["sectionName"],
    templates: {
      in_app: { subject: "{{sectionName}} needs a correction", body: "HR returned {{sectionName}} on your joining form. Open the form to see why and correct it." },
      email: {
        subject: "Your joining form: {{sectionName}} needs a correction",
        body: "HR returned {{sectionName}} on your joining form.\n\nOpen your joining form in the portal to see why and send it again.",
      },
    },
    doNotSendWhen: "The item was not returned (verifying or submitting sends nothing to the joiner).",
    priority: "P1",
    deliveryPriority: "normal",
    immediate: false,
    sampleData: { sectionName: "Education" },
  },
  // NT-19-RESCHEDULED (spec 46 §7, decision 46-21): HR moved a joining date. Sent to the joiner and to each owner of an
  // open task once per reschedule. Wording and priority are a proposal for the owner's sign-off.
  {
    type: "NT-19-RESCHEDULED",
    name: "Joining date changed",
    description: "HR moved a joining date; the joiner and the owners of open onboarding tasks are told the new date.",
    owner: "Onboarding (spec 46)",
    category: "general",
    channels: ["in_app", "email"],
    variables: ["employeeName", "joiningDate"],
    templates: {
      in_app: { subject: "Joining date changed: {{employeeName}}", body: "{{employeeName}} now joins on {{joiningDate}}. Open tasks have moved to match." },
      email: {
        subject: "Joining date changed: {{employeeName}}",
        body: "{{employeeName}} now joins on {{joiningDate}}.\n\nThe due dates of open onboarding tasks have moved to match. Open the portal to see them.",
      },
    },
    doNotSendWhen: "The joining date did not change, or the joining was cancelled or has already happened.",
    priority: "P1",
    deliveryPriority: "normal",
    immediate: false,
    sampleData: { employeeName: "Ishita Bose", joiningDate: "20 Dec 2026" },
  },
  // Spec 48: a future optional-holiday pick was revoked — by HR with a reason, or because a transfer, an eligibility
  // change or the holiday becoming mandatory made it invalid. Sent to the employee only; the allowance is freed.
  {
    type: "HOLIDAY-PICK-REVOKED",
    name: "Optional holiday pick revoked",
    description: "An optional holiday you picked no longer applies to you; the pick was revoked and your allowance freed.",
    owner: "Holidays (spec 48)",
    category: "general",
    channels: ["in_app", "email"],
    variables: ["holidayName", "holidayDate", "reason"],
    templates: {
      in_app: { subject: "Optional holiday revoked: {{holidayName}}", body: "Your pick of {{holidayName}} on {{holidayDate}} was revoked: {{reason}}. You can pick another optional holiday." },
      email: {
        subject: "Optional holiday revoked: {{holidayName}}",
        body: "Your pick of {{holidayName}} on {{holidayDate}} was revoked: {{reason}}.\n\nThat day is a working day for you unless you pick it again. Open the portal to see your holidays.",
      },
    },
    doNotSendWhen: "The pick was cancelled by the employee, or the holiday date has already passed.",
    priority: "P1",
    deliveryPriority: "normal",
    immediate: true,
    sampleData: { holidayName: "Regional festival", holidayDate: "14 Jan 2027", reason: "A different holiday calendar applies on 14 Jan 2027" },
  },
  // Spec 78 (RBAC-OVR-1, decision D-78-2): PRD §7 rule 6 says the person whose access changed is told. Raised when one of
  // their individual permissions is added, changed, revoked (by an administrator, the access review or automatically
  // after a role change) or reset to inherited. In-app only in P0 — email and other advanced notices are P1 — which is
  // why it is not NT-06 (NT-06 also emails). A mandatory security notice: preferences never suppress it.
  {
    type: "USER-PERMISSION-CHANGED",
    name: "Individual permissions changed",
    description: "One of your individual permissions was added, changed, revoked or reset — sent to you only.",
    owner: "Individual user permissions (spec 78)",
    category: "security",
    channels: ["in_app"],
    variables: ["changeSummary", "actorName"],
    templates: {
      in_app: {
        subject: "Your permissions changed",
        body: "{{changeSummary}}{{#actorName}} Changed by {{actorName}}.{{/actorName}} If this is not what you expected, contact your administrator.",
      },
    },
    doNotSendWhen: "Never suppressed: a mandatory security notice. Not sent for a save that changes nothing.",
    priority: "P0",
    deliveryPriority: "urgent",
    immediate: true,
    sampleData: { changeSummary: "Your individual permissions were changed: Upload employee documents is now denied.", actorName: "Priya Mehta" },
  },
  // Decision OWN-1: the organization owner hears about what happens in their company, whoever does it. Raised by
  // `notifyOwnerOfActivity` (lib/notify/owner-activity.ts) from the audit row of the change, in the same transaction — so a
  // change that rolls back tells nobody, and a retried request tells the owner once. Never sent for the owner's own
  // actions, reads, background jobs or employees' own self-service steps. `detail` is built from the action and names the
  // person or thing affected; no value of a protected field ever goes in it (account numbers, identity numbers, medical).
  {
    type: "OWNER-ACTIVITY",
    name: "Organization activity",
    description: "Someone changed employees, the organization, policies, shifts or approvals in your company — sent to the organization owner.",
    owner: "Organization owner (decision OWN-1)",
    category: "general",
    channels: ["in_app", "email"],
    variables: ["activity", "detail", "actorName"],
    templates: {
      in_app: { subject: "{{activity}}", body: "{{detail}} By {{actorName}}." },
      email: { subject: "{{activity}}", body: "{{detail}} By {{actorName}}.\n\nOpen the portal for the details." },
    },
    doNotSendWhen:
      "The owner made the change themselves; the action is a read, a sign-in, a background job or an employee's own self-service step; or the owner has switched this type off (it is optional).",
    priority: "P1",
    deliveryPriority: "low",
    immediate: false,
    sampleData: { activity: "Employee bank details updated", detail: "The bank details of Arjun Mehta were updated.", actorName: "Neha Kapoor" },
  },
  {
    type: "OWNER-SECURITY-ACTIVITY",
    name: "Organization security activity",
    description: "Someone changed roles, permissions, user accounts or security settings in your company — sent to the organization owner.",
    owner: "Organization owner (decision OWN-1)",
    category: "security",
    channels: ["in_app", "email"],
    variables: ["activity", "detail", "actorName"],
    templates: {
      in_app: { subject: "{{activity}}", body: "{{detail}} By {{actorName}}." },
      email: {
        subject: "Security: {{activity}}",
        body: "{{detail}} By {{actorName}}.\n\nIf this is not what you expected, review it in the portal.",
      },
    },
    doNotSendWhen: "Never suppressed for another person's change: a mandatory security notice. Not sent for the owner's own actions.",
    priority: "P0",
    deliveryPriority: "urgent",
    immediate: true,
    sampleData: { activity: "Role given", detail: "Rahul Verma was given a role.", actorName: "Neha Kapoor" },
  },
]);

/**
 * The daily digest email (NTF-003, spec 45). A template, not a type anything raises: `notify()` cannot send it, and it
 * is not in the preference list (the digest has its own switch). It is in the template editor, and passes the same
 * validation and whitelist checks as every type. `itemList` is built by the digest job from the in-app TITLES of the
 * notices it collects — text already rendered from whitelisted variables — plus a portal link each; nothing else.
 */
export const DIGEST_TEMPLATE_TYPE = "DIGEST";

export const DIGEST_NOTIFICATION: NotificationTypeDefinition = (() => {
  const definition: NotificationTypeDefinition = {
    type: DIGEST_TEMPLATE_TYPE,
    name: "Daily digest",
    description: "One email a day listing the low-priority notices a user chose to receive together.",
    owner: "Notifications (spec 45)",
    category: "general",
    channels: ["email"],
    variables: ["itemCount", "digestDate", "itemList"],
    templates: {
      email: {
        subject: "Your daily summary: {{itemCount}} notices",
        body: "Here is what happened up to {{digestDate}}:\n\n{{itemList}}\n\nYou receive this summary instead of separate emails for low-priority notices. You can change that in your notification settings.",
      },
    },
    doNotSendWhen: "No low-priority notice is waiting for the user — no items, no email.",
    priority: "P1",
    deliveryPriority: "normal",
    immediate: false,
    sampleData: {
      itemCount: "3",
      digestDate: "4 Dec 2026",
      itemList:
        "• Work visa expires on 28 Dec 2026\n  https://app.example.com/core-hr/employees/sample\n• Passport expires on 2 Jan 2027\n  https://app.example.com/core-hr/employees/sample\n• Driving licence expires on 9 Jan 2027\n  https://app.example.com/core-hr/employees/sample",
    },
  };
  validateNotificationType(definition);
  return definition;
})();

/** Every text a tenant can edit: the raisable types, then the digest. */
export const TEMPLATE_TYPES: readonly NotificationTypeDefinition[] = [...NOTIFICATION_TYPES, DIGEST_NOTIFICATION];

const BY_TYPE = new Map(NOTIFICATION_TYPES.map((definition) => [definition.type, definition]));
const TEMPLATE_BY_TYPE = new Map(TEMPLATE_TYPES.map((definition) => [definition.type, definition]));

/** A type `notify()` may raise. The digest template is deliberately not one. */
export const getNotificationType = (type: string): NotificationTypeDefinition | undefined => BY_TYPE.get(type);

/** Any editable text, the digest included (template editor, email job). */
export const getTemplateDefinition = (type: string): NotificationTypeDefinition | undefined => TEMPLATE_BY_TYPE.get(type);

/** Spec 45: an email that goes at once whatever the quiet hours or digest settings say. */
export const bypassesQuietHours = (definition: Pick<NotificationTypeDefinition, "deliveryPriority" | "immediate">): boolean =>
  definition.deliveryPriority === "urgent" || definition.immediate;

export const isMandatoryType = (definition: Pick<NotificationTypeDefinition, "category">): boolean =>
  isMandatoryNotificationCategory(definition.category);

export type NotificationOverrides = Partial<Record<NotificationChannel, NotificationText>>;

/** The text for one channel: the tenant's override if it has one, else the default. */
export const textFor = (definition: NotificationTypeDefinition, channel: NotificationChannel, overrides: NotificationOverrides = {}): NotificationText | undefined =>
  overrides[channel] ?? definition.templates[channel];

export const renderText = (definition: NotificationTypeDefinition, text: NotificationText, data: TemplateData): NotificationText => ({
  subject: toSingleLine(renderTemplate(text.subject, data, definition.variables)),
  body: renderTemplate(text.body, data, definition.variables).trim(),
});

/**
 * The email for one notification: its subject and plain-text body, ending with a link to the secure portal. The
 * link is the only thing that points anywhere — the body itself carries only whitelisted variables.
 */
export const buildEmail = (
  definition: NotificationTypeDefinition,
  data: TemplateData,
  options: { overrides?: NotificationOverrides; portalUrl: string },
): NotificationText | null => {
  const text = textFor(definition, "email", options.overrides);
  if (!text) return null;
  const rendered = renderText(definition, text, data);
  return { subject: rendered.subject, body: `${rendered.body}\n\nOpen in the portal: ${options.portalUrl}` };
};

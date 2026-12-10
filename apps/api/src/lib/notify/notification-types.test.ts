import { describe, expect, it } from "vitest";
import { FIELD_GROUPS } from "@hrms/shared";
import { registerProtectedFieldShape } from "../field-protection/field-protection-registry.js";
import { disallowedVariables } from "./notification-template.js";
import {
  DIGEST_NOTIFICATION,
  NOTIFICATION_TYPES,
  TEMPLATE_TYPES,
  assertVariablesAreSafe,
  bypassesQuietHours,
  getTemplateDefinition,
  buildEmail,
  forbiddenVariableReason,
  getNotificationType,
  isMandatoryType,
  textFor,
  validateNotificationType,
  type NotificationTypeDefinition,
} from "./notification-types.js";

const base: NotificationTypeDefinition = {
  type: "NT-TEST",
  name: "Test",
  description: "A test type",
  owner: "tests",
  category: "general",
  channels: ["in_app", "email"],
  variables: ["who"],
  templates: {
    in_app: { subject: "Hello {{who}}", body: "Body for {{who}}" },
    email: { subject: "Hello {{who}}", body: "Body for {{who}}" },
  },
  doNotSendWhen: "never",
  priority: "P1",
  deliveryPriority: "normal",
  immediate: false,
  sampleData: { who: "Asha" },
};

describe("NTF-001 the catalogue", () => {
  it("defines NT-01 … NT-06, NT-12 and NT-24, each once", () => {
    expect(NOTIFICATION_TYPES.map((definition) => definition.type)).toEqual(["NT-07", "NT-09", "NT-08", "ATTENDANCE-AUTO-CLOCK-OUT", "ATTENDANCE-AUTO-CLOCK-OUT-SELF", "NT-21", "NT-21-WITHDRAWN", "NT-01", "NT-02", "NT-03", "NT-04", "NT-05", "NT-06", "NT-12", "NT-24", "NT-19", "NT-19-DUE", "NT-19-OVERDUE", "NT-19-RETURNED", "NT-19-RESCHEDULED", "HOLIDAY-PICK-REVOKED", "USER-PERMISSION-CHANGED", "OWNER-ACTIVITY", "OWNER-SECURITY-ACTIVITY"]);
  });

  it.each(NOTIFICATION_TYPES.map((definition) => [definition.type, definition] as const))(
    "%s has an owner, a template per channel, a do-not-send rule and passes its own validation",
    (_type, definition) => {
      expect(definition.owner).not.toBe("");
      expect(definition.doNotSendWhen).not.toBe("");
      expect(() => validateNotificationType(definition)).not.toThrow();
      for (const channel of definition.channels) expect(definition.templates[channel]).toBeDefined();
    },
  );

  it.each(NOTIFICATION_TYPES.map((definition) => [definition.type, definition] as const))(
    "%s: every variable its templates use is whitelisted, and none is pay, bank or statutory data",
    (_type, definition) => {
      for (const text of Object.values(definition.templates)) {
        expect(disallowedVariables(text!.subject, definition.variables)).toEqual([]);
        expect(disallowedVariables(text!.body, definition.variables)).toEqual([]);
      }
      for (const variable of definition.variables) expect(forbiddenVariableReason(variable), variable).toBeNull();
    },
  );

  it("PRD §16 channels: NT-05 is email only, the rest have both", () => {
    expect(getNotificationType("NT-05")?.channels).toEqual(["email"]);
    for (const type of ["NT-01", "NT-02", "NT-03", "NT-04", "NT-06", "NT-12", "NT-24"]) expect(getNotificationType(type)?.channels).toEqual(["in_app", "email"]);
  });

  it("NT-05 and NT-06 are in a mandatory category (NTF-002); the approvals and NT-24 are not", () => {
    expect(isMandatoryType(getNotificationType("NT-05")!)).toBe(true);
    expect(isMandatoryType(getNotificationType("NT-06")!)).toBe(true);
    for (const type of ["NT-01", "NT-02", "NT-03", "NT-04", "NT-12", "NT-24"]) expect(isMandatoryType(getNotificationType(type)!)).toBe(false);
  });
});

describe("no salary figures in notifications (PRD §6.3)", () => {
  it.each([
    "salary",
    "netSalary",
    "ctc",
    "amount",
    "grossPay",
    "net_pay",
    "bonus",
    "bankAccount",
    "bank_account_number",
    "ifsc",
    "pan",
    "aadhaar",
    "deduction",
    "medicalNotes",
    "disciplinaryReason",
  ])("%s may not be a notification variable", (name) => {
    expect(forbiddenVariableReason(name)).not.toBeNull();
    expect(() => assertVariablesAreSafe({ type: "NT-TEST", variables: [name] })).toThrow(/may not use the variable/);
  });

  it.each(["company", "requesterName", "requestType", "decision", "reason", "thresholdPercent", "panel"])("%s is fine", (name) => {
    expect(forbiddenVariableReason(name)).toBeNull();
  });

  it("every field group name is refused, as are the fields a protected shape registers", () => {
    for (const group of FIELD_GROUPS) expect(forbiddenVariableReason(group)).not.toBeNull();

    registerProtectedFieldShape({ name: "NotificationTestShape", fields: [{ key: "secretThing", group: "salary", mask: () => "***" }] });
    expect(forbiddenVariableReason("secretThing")).toMatch(/protected field/);
  });

  it("a type whose whitelist names a salary variable cannot be defined", () => {
    expect(() => validateNotificationType({ ...base, variables: ["who", "salary"] })).toThrow(/NT-TEST may not use the variable/);
  });

  it("a payroll-category email renders a link to the portal and no amount", () => {
    const payroll: NotificationTypeDefinition = {
      ...base,
      type: "NT-PAYROLL-TEST",
      category: "payroll",
      variables: ["employeeName", "period"],
      sampleData: { employeeName: "Asha", period: "October 2026" },
      templates: {
        in_app: { subject: "Payslip ready", body: "{{employeeName}}, your payslip for {{period}} is ready." },
        email: { subject: "Your payslip for {{period}} is ready", body: "Hello {{employeeName}}, your payslip for {{period}} is ready in the secure portal." },
      },
    };
    expect(() => validateNotificationType(payroll)).not.toThrow();

    // Even when a caller smuggles an amount into the data, nothing but whitelisted variables renders.
    const email = buildEmail(payroll, { employeeName: "Asha", period: "October 2026", amount: 91000, netSalary: "91,000" }, { portalUrl: "https://app.example.com/payslips" });
    expect(email?.body).toContain("https://app.example.com/payslips");
    expect(email?.body).toContain("Asha");
    expect(`${email?.subject} ${email?.body}`).not.toMatch(/91,?000/);
  });

  it("a type whose template uses a variable it does not whitelist cannot be defined", () => {
    expect(() =>
      validateNotificationType({ ...base, templates: { ...base.templates, email: { subject: "Hi", body: "You earn {{salary}}" } } }),
    ).toThrow(/does not whitelist/);
  });

  it("an unclosed section in a default template cannot be defined", () => {
    expect(() => validateNotificationType({ ...base, templates: { ...base.templates, email: { subject: "Hi", body: "{{#who}}x" } } })).toThrow(/unclosed section/);
  });

  it("a listed channel without a template, or a type with no do-not-send rule, cannot be defined", () => {
    expect(() => validateNotificationType({ ...base, templates: { email: base.templates.email } })).toThrow(/no in_app template/);
    expect(() => validateNotificationType({ ...base, doNotSendWhen: " " })).toThrow(/must say when it is not sent/);
  });
});

describe("buildEmail", () => {
  const nt04 = getNotificationType("NT-04")!;

  it("renders the default text and ends with the portal link", () => {
    const email = buildEmail(nt04, { requestType: "leave", decision: "rejected", decidedBy: "Ravi", reason: "Overlaps the audit" }, { portalUrl: "https://app.example.com/ess" });
    expect(email?.subject).toBe("Your leave request was rejected");
    expect(email?.body).toContain("Reason: Overlaps the audit");
    expect(email?.body.endsWith("Open in the portal: https://app.example.com/ess")).toBe(true);
  });

  it("leaves the reason out of an approval", () => {
    const email = buildEmail(nt04, { requestType: "leave", decision: "approved", decidedBy: "Ravi" }, { portalUrl: "https://x.example" });
    expect(email?.body).not.toContain("Reason");
  });

  it("uses the tenant's override in place of the default, still limited to the whitelist", () => {
    const email = buildEmail(
      nt04,
      { requestType: "leave", decision: "approved", decidedBy: "Ravi", salary: 1 },
      { portalUrl: "https://x.example", overrides: { email: { subject: "Update: {{requestType}} {{decision}}", body: "{{decidedBy}} says {{decision}}. {{salary}}" } } },
    );
    expect(email?.subject).toBe("Update: leave approved");
    expect(email?.body).toContain("Ravi says approved.");
    expect(email?.body).not.toContain("1\n");
  });

  it("puts a one-line subject even when a value contains a line break", () => {
    const email = buildEmail(nt04, { requestType: "leave\nBcc: x@example.com", decision: "approved", decidedBy: "R" }, { portalUrl: "https://x.example" });
    expect(email?.subject).not.toMatch(/[\r\n]/);
  });

  it("returns null for a type with no email template", () => {
    expect(buildEmail({ ...base, channels: ["in_app"], templates: { in_app: base.templates.in_app } }, {}, { portalUrl: "https://x.example" })).toBeNull();
  });

  it("textFor prefers the override and falls back to the default per channel", () => {
    expect(textFor(nt04, "email", { email: { subject: "S", body: "B" } })).toEqual({ subject: "S", body: "B" });
    expect(textFor(nt04, "email", { in_app: { subject: "S", body: "B" } })).toBe(nt04.templates.email);
  });
});

// ── Spec 45 ─────────────────────────────────────────────────────────────────────────────────────
describe("spec 45: delivery priority", () => {
  it("test 7: a type without a delivery priority (or with an unknown one) is refused at registration", () => {
    const { deliveryPriority: _omitted, ...withoutPriority } = base;
    expect(() => validateNotificationType(withoutPriority as NotificationTypeDefinition)).toThrow(/must declare a delivery priority/);
    expect(() => validateNotificationType({ ...base, deliveryPriority: "critical" as never })).toThrow(/must declare a delivery priority/);
  });

  it("a type must say whether it is immediate, cannot be low and immediate, and needs one sample per variable", () => {
    const { immediate: _omitted, ...withoutImmediate } = base;
    expect(() => validateNotificationType(withoutImmediate as NotificationTypeDefinition)).toThrow(/immediate/);
    expect(() => validateNotificationType({ ...base, deliveryPriority: "low", immediate: true })).toThrow(/both low priority and immediate/);
    expect(() => validateNotificationType({ ...base, sampleData: {} })).toThrow(/one sample value per variable/);
    expect(() => validateNotificationType({ ...base, sampleData: { who: "Asha", extra: "x" } })).toThrow(/one sample value per variable/);
    expect(() => validateNotificationType({ ...base, sampleData: { who: " " } })).toThrow(/empty/);
  });

  it("the approved starting set: security and NT-03 urgent; NT-01/04/24 normal but immediate; NT-02 normal; NT-12 low", () => {
    const rating = Object.fromEntries(NOTIFICATION_TYPES.map((d) => [d.type, `${d.deliveryPriority}${d.immediate ? "+immediate" : ""}`]));
    expect(rating).toEqual({
      // Spec 53, 54 and 56 types: not in the approved starting set, rated as ordinary in-app notices.
      "NT-07": "normal",
      "NT-08": "normal",
      "NT-09": "normal",
      "NT-01": "normal+immediate",
      "NT-02": "normal",
      "NT-03": "urgent",
      "NT-04": "normal+immediate",
      "NT-05": "urgent+immediate",
      "NT-06": "urgent+immediate",
      "NT-12": "low",
      "NT-24": "normal+immediate",
      // Spec 46 (spec 45 §Notes): assignment and "returned" normal; the reminder and the overdue notice low.
      "NT-19": "normal",
      "NT-19-DUE": "low",
      "NT-19-OVERDUE": "low",
      "NT-19-RETURNED": "normal",
      "NT-19-RESCHEDULED": "normal",
      "NT-21": "normal+immediate",
      "NT-21-WITHDRAWN": "normal+immediate",
      // Spec 48: the employee must know at once that a picked day is a working day again.
      "HOLIDAY-PICK-REVOKED": "normal+immediate",
      // Automatic clock out: reviewers are told at once; the employee's own notice follows the normal rules.
      "ATTENDANCE-AUTO-CLOCK-OUT": "normal+immediate",
      "ATTENDANCE-AUTO-CLOCK-OUT-SELF": "normal",
      // Spec 78 (D-78-2): a mandatory security notice, in-app only.
      "USER-PERMISSION-CHANGED": "urgent+immediate",
      "OWNER-ACTIVITY": "low",
      "OWNER-SECURITY-ACTIVITY": "urgent+immediate",
    });
  });

  it("every security (mandatory) type bypasses quiet hours, and every PRD 'Immediately' type does too", () => {
    for (const definition of NOTIFICATION_TYPES.filter((d) => isMandatoryType(d))) expect(bypassesQuietHours(definition), definition.type).toBe(true);
    for (const type of ["NT-01", "NT-04", "NT-05", "NT-06", "NT-24"]) expect(bypassesQuietHours(getNotificationType(type)!), type).toBe(true);
    expect(bypassesQuietHours(getNotificationType("NT-02")!)).toBe(false);
    expect(bypassesQuietHours(getNotificationType("NT-12")!)).toBe(false);
  });

  it("the PRD build priority (P0/P1) is untouched", () => {
    expect(Object.fromEntries(NOTIFICATION_TYPES.map((d) => [d.type, d.priority]))).toEqual({
      // PRD §16: NT-07 and NT-09 are P1; NT-08 is P2 (spec 54).
      "NT-07": "P1", "NT-08": "P2", "NT-09": "P1",
      "NT-01": "P0", "NT-02": "P0", "NT-03": "P0", "NT-04": "P0", "NT-05": "P0", "NT-06": "P0", "NT-12": "P1", "NT-24": "P1",
      // PRD §16 lists NT-19 as P2; spec 46 builds it with ONB-002 (P1). Deviation awaiting owner sign-off (decision 46-9).
      "NT-19": "P1", "NT-19-DUE": "P1", "NT-19-OVERDUE": "P1", "NT-19-RETURNED": "P1", "NT-19-RESCHEDULED": "P1",
      "NT-21": "P1",
      "NT-21-WITHDRAWN": "P1",
      "HOLIDAY-PICK-REVOKED": "P1",
      "ATTENDANCE-AUTO-CLOCK-OUT": "P1",
      "ATTENDANCE-AUTO-CLOCK-OUT-SELF": "P1",
      // Spec 78: PRD §7 rule 6 (permission change notice) is P0 (decision D-78-2).
      "USER-PERMISSION-CHANGED": "P0",
      "OWNER-ACTIVITY": "P1",
      "OWNER-SECURITY-ACTIVITY": "P0",
    });
  });
});

describe("spec 45: the digest template", () => {
  it("test 6: the digest's variables pass the same no-pay/bank/statutory check as every type, and its templates use only them", () => {
    expect(() => validateNotificationType(DIGEST_NOTIFICATION)).not.toThrow();
    for (const variable of DIGEST_NOTIFICATION.variables) expect(forbiddenVariableReason(variable), variable).toBeNull();
    for (const definition of TEMPLATE_TYPES) expect(() => assertVariablesAreSafe(definition)).not.toThrow();
  });

  it("is editable but cannot be raised: not a notify() type, not in the preference list", () => {
    expect(getTemplateDefinition("DIGEST")).toBe(DIGEST_NOTIFICATION);
    expect(getNotificationType("DIGEST")).toBeUndefined();
    expect(NOTIFICATION_TYPES.some((d) => d.type === "DIGEST")).toBe(false);
    expect(TEMPLATE_TYPES.at(-1)).toBe(DIGEST_NOTIFICATION);
  });

  it("renders its sample with a portal link and no salary figure", () => {
    const email = buildEmail(DIGEST_NOTIFICATION, { ...DIGEST_NOTIFICATION.sampleData, salary: "91,000" }, { portalUrl: "https://app.example.com/notifications" });
    expect(email?.subject).toBe("Your daily summary: 3 notices");
    expect(email?.body).toContain("Work visa expires on 28 Dec 2026");
    expect(email?.body).toContain("https://app.example.com/notifications");
    expect(email?.body).not.toMatch(/91,?000/);
  });

  it("every type has a sample per variable, so the editor can preview each one", () => {
    for (const definition of TEMPLATE_TYPES) expect(Object.keys(definition.sampleData).sort(), definition.type).toEqual([...definition.variables].sort());
  });
});

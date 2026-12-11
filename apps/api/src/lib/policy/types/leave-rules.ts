import { z } from "zod";
import { GENDERS } from "@hrms/shared";
import { registerPolicyType } from "../registry.js";

export const LEAVE_RULES = "leave_rules";

// Decimal strings retain quarters such as 1.75 without binary floating point rounding.
const quantity = z.string().regex(/^\d{1,7}(?:\.\d{1,2})?$/, "Use a non-negative quantity with at most two decimal places");
const days = z.number().int().min(0);
const rule = z.strictObject({
  leaveTypeId: z.string().min(1),
  eligibility: z.strictObject({
    genders: z.array(z.enum(GENDERS)).min(1, "Select at least one eligible gender, or choose any gender").nullable(),
    minimumTenureDays: days,
    probation: z.enum(["allowed", "not_allowed", "capped"]),
    probationCap: quantity.nullable(),
  }),
  application: z.strictObject({
    halfDayAllowed: z.boolean(),
    minimumNoticeDays: days,
    maximumBackdateDays: days,
    maximumConsecutive: quantity.nullable(),
    documentThreshold: quantity.nullable(),
    documentTypeId: z.string().min(1).nullable(),
  }),
  balance: z.strictObject({
    overdraftAllowed: z.boolean(),
    maximumOverdraft: quantity,
    insufficientBalance: z.enum(["block", "convert_to_unpaid"]),
  }),
  accrual: z.strictObject({
    frequency: z.enum(["none", "yearly", "monthly"]),
    annualGrant: quantity.nullable(),
    monthlyAmount: quantity.nullable(),
    monthlyDay: z.number().int().min(1).max(31).nullable(),
    proRata: z.enum(["none", "days", "months"]),
    joiningDayCutoff: z.number().int().min(1).max(31).nullable(),
    rounding: z.enum(["none", "nearest_half", "down_half", "up_half"]),
    probation: z.enum(["accrue_unusable", "no_accrual"]),
  }),
  leaveYearStartMonth: z.number().int().min(1).max(12).nullable(),
  carryForward: z.strictObject({
    cap: quantity,
    expiryMonths: days.nullable(),
    excess: z.enum(["lapse", "encashable"]),
    maximumEncashable: quantity.nullable(),
  }),
}).superRefine((value, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
  if (value.eligibility.probation === "capped" && value.eligibility.probationCap === null) issue(["eligibility", "probationCap"], "Enter the probation cap");
  if (value.eligibility.probation !== "capped" && value.eligibility.probationCap !== null) issue(["eligibility", "probationCap"], "Clear the probation cap");
  if ((value.application.documentThreshold === null) !== (value.application.documentTypeId === null)) issue(["application", "documentTypeId"], "Set both the document threshold and type");
  if (!value.balance.overdraftAllowed && !/^0(?:\.0{1,2})?$/.test(value.balance.maximumOverdraft)) issue(["balance", "maximumOverdraft"], "Disable overdraft with a zero maximum");
  if (value.accrual.frequency === "yearly" && value.accrual.annualGrant === null) issue(["accrual", "annualGrant"], "Enter the annual grant");
  if (value.accrual.frequency === "monthly" && (value.accrual.monthlyAmount === null || value.accrual.monthlyDay === null)) issue(["accrual", "monthlyAmount"], "Enter the monthly amount and day");
  if (value.accrual.frequency !== "yearly" && value.accrual.annualGrant !== null) issue(["accrual", "annualGrant"], "Clear the annual grant for this accrual frequency");
  if (value.accrual.frequency !== "monthly" && (value.accrual.monthlyAmount !== null || value.accrual.monthlyDay !== null)) issue(["accrual", "monthlyAmount"], "Clear the monthly settings for this accrual frequency");
  if (value.accrual.frequency === "none" && (value.accrual.proRata !== "none" || value.accrual.rounding !== "none")) issue(["accrual", "proRata"], "Clear pro-rata and rounding when accrual is off");
  if (value.accrual.proRata === "months" && value.accrual.joiningDayCutoff === null) issue(["accrual", "joiningDayCutoff"], "Enter the joining day cut-off");
  if (value.accrual.proRata !== "months" && value.accrual.joiningDayCutoff !== null) issue(["accrual", "joiningDayCutoff"], "Clear the joining day cut-off");
  if (value.carryForward.excess === "encashable" && value.carryForward.maximumEncashable === null) issue(["carryForward", "maximumEncashable"], "Enter the encashment maximum");
  if (value.carryForward.excess !== "encashable" && value.carryForward.maximumEncashable !== null) issue(["carryForward", "maximumEncashable"], "Clear the encashment maximum");
});

export const leaveRulesSchema = z.strictObject({ schemaVersion: z.literal(1), policyName: z.string().trim().min(1).max(100), rules: z.array(rule).max(500) }).superRefine((value, ctx) => {
  const ids = new Set<string>();
  value.rules.forEach((entry, index) => {
    if (ids.has(entry.leaveTypeId)) ctx.addIssue({ code: "custom", path: ["rules", index, "leaveTypeId"], message: "Each leave type can have one rule block" });
    ids.add(entry.leaveTypeId);
  });
});

export type LeaveRulesConfig = z.infer<typeof leaveRulesSchema>;

registerPolicyType<LeaveRulesConfig>({
  type: LEAVE_RULES,
  label: "Leave rules",
  scopes: ["none", "entity", "branch", "group"],
  publishPermission: "leave:policy",
  schema: leaveRulesSchema,
  defaults: { schemaVersion: 1, policyName: "Leave rules", rules: [] },
  describe: (config) => `${config.policyName} · ${config.rules.length} leave type rule(s)`,
  validateBeforePublish: async (_db, config) => config.rules.length === 0
    ? { field: "config.rules", message: "Add at least one leave type rule before publishing" }
    : null,
  checkReferences: async (db, config) => {
    for (const [index, entry] of config.rules.entries()) {
      const leaveType = await db.leaveType.findUnique({ where: { id: entry.leaveTypeId }, select: { id: true, status: true, unit: true } });
      if (!leaveType) return { field: `config.rules.${index}.leaveTypeId`, message: "Choose a leave type from your company" };
      if (leaveType.status !== "active") return { field: `config.rules.${index}.leaveTypeId`, message: "Activate this leave type before configuring it" };
      if (leaveType.unit === "hour" && entry.application.halfDayAllowed) return { field: `config.rules.${index}.application.halfDayAllowed`, message: "Half-day applies only to day-based leave" };
      // Application and balance quantities use half-day steps. Accrual amounts retain
      // hundredths (for example 1.75); the ledger spec decides posting precision.
      if (leaveType.unit === "day") {
        for (const [field, amount] of [
          ["eligibility.probationCap", entry.eligibility.probationCap],
          ["application.maximumConsecutive", entry.application.maximumConsecutive],
          ["application.documentThreshold", entry.application.documentThreshold],
          ["balance.maximumOverdraft", entry.balance.maximumOverdraft],
          ["carryForward.cap", entry.carryForward.cap],
          ["carryForward.maximumEncashable", entry.carryForward.maximumEncashable],
        ] as const) {
          if (amount !== null && Number(amount) * 2 % 1 !== 0) return { field: `config.rules.${index}.${field}`, message: "Use half-day steps for this day-based leave type" };
        }
      }
      if (entry.application.documentTypeId) {
        const documentType = await db.documentType.findUnique({ where: { id: entry.application.documentTypeId }, select: { id: true } });
        if (!documentType) return { field: `config.rules.${index}.application.documentTypeId`, message: "Choose a document type from your company" };
      }
    }
    return null;
  },
});

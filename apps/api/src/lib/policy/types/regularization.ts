import { z } from "zod";
import { registerPolicyType } from "../registry.js";

export const REGULARIZATION_POLICY = "regularization";
export const regularizationKinds = ["missing_in", "missing_out", "wrong_time", "on_duty"] as const;
export const regularizationPolicySchema = z.strictObject({
  schemaVersion: z.literal(1),
  monthlyCap: z.number().int().min(0).max(31).meta({ title: "Requests per attendance period" }),
  allowedKinds: z.array(z.enum(regularizationKinds)).max(4).meta({ title: "Allowed request types" }),
  maxDaysBack: z.number().int().min(0).max(365).meta({ title: "Days back" }),
  evidenceRequiredFor: z.array(z.enum(regularizationKinds)).max(4).meta({ title: "Evidence required for" }),
  advisoryThresholdPercent: z.number().int().min(1).max(100).meta({ title: "Frequent request advisory percent" }),
}).refine((value) => value.evidenceRequiredFor.every((kind) => value.allowedKinds.includes(kind)), {
  path: ["evidenceRequiredFor"], message: "Evidence requirements must be for allowed request types",
});
export type RegularizationPolicy = z.infer<typeof regularizationPolicySchema>;
export const REGULARIZATION_DEFAULTS: RegularizationPolicy = {
  schemaVersion: 1, monthlyCap: 0, allowedKinds: [], maxDaysBack: 30, evidenceRequiredFor: [], advisoryThresholdPercent: 20,
};
registerPolicyType<RegularizationPolicy>({ type: REGULARIZATION_POLICY, label: "Attendance regularization", scopes: ["none", "entity", "branch", "group"],
  schema: regularizationPolicySchema, defaults: REGULARIZATION_DEFAULTS,
  describe: (config) => `${config.monthlyCap} requests per attendance period; ${config.maxDaysBack} days back` });

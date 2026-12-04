import { z } from "zod";
import { registerPolicyType } from "../registry.js";

export const NOTICE_PERIOD = "notice_period";
export const noticeDurationSchema = z.strictObject({
  length: z.number().int().min(1).max(3650),
  unit: z.enum(["days", "months"]),
});
export const noticePeriodSchema = z.strictObject({
  schemaVersion: z.literal(1),
  probation: noticeDurationSchema.nullable(),
  confirmed: noticeDurationSchema.nullable(),
});
export type NoticeDuration = z.infer<typeof noticeDurationSchema>;
export type NoticePeriod = z.infer<typeof noticePeriodSchema>;

export const NOTICE_PERIOD_DEFAULTS: NoticePeriod = {
  schemaVersion: 1,
  probation: null,
  confirmed: null,
};

registerPolicyType<NoticePeriod>({
  type: NOTICE_PERIOD,
  label: "Notice period",
  scopes: ["none", "entity", "branch"],
  schema: noticePeriodSchema,
  defaults: NOTICE_PERIOD_DEFAULTS,
  describe: ({ probation, confirmed }) =>
    `Probation: ${probation ? `${probation.length} ${probation.unit}` : "not configured"}; confirmed: ${confirmed ? `${confirmed.length} ${confirmed.unit}` : "not configured"}`,
});

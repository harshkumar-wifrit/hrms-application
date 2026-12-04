// `probation_period` — how long probation lasts for a new joiner (spec 46, W-4 step 6; consumed on day one).
//
// No universal duration is invented: the built-in default is length 0, which means "not configured" — no end date is
// calculated and HR is asked to type one. A company publishes its own rule (whole company, a legal entity or a branch,
// effective-dated like every policy), in days or months (G-10: both offered). Group scope is not offered because
// employee groups do not exist yet (G-09: `none` is included, as the framework requires).
import { z } from "zod";
import { registerPolicyType } from "../registry.js";

export const PROBATION_PERIOD = "probation_period";

export const PROBATION_UNITS = ["days", "months"] as const;
export type ProbationUnit = (typeof PROBATION_UNITS)[number];

export const probationPeriodSchema = z.strictObject({
  schemaVersion: z.literal(1),
  length: z
    .number({ message: "Enter the probation length" })
    .int("Use a whole number")
    .min(0, "Use 0 or more (0 means no automatic end date)")
    .max(1095, "At most 1095 (three years in days)")
    .meta({ title: "Length", description: "How long probation lasts from the joining date. 0 means no end date is set automatically." }),
  unit: z.enum(PROBATION_UNITS, { message: "Choose days or months" }).meta({ title: "Unit", description: "Days or calendar months." }),
});

export type ProbationPeriod = z.infer<typeof probationPeriodSchema>;

/** "Not configured": nothing is calculated until the company publishes its own rule. */
export const PROBATION_PERIOD_DEFAULTS: ProbationPeriod = { schemaVersion: 1, length: 0, unit: "months" };

export const describeProbation = (config: ProbationPeriod): string =>
  config.length === 0
    ? "Not configured — HR types each probation end date"
    : `${config.length} ${config.unit === "months" ? (config.length === 1 ? "month" : "months") : config.length === 1 ? "day" : "days"} from the joining date`;

registerPolicyType<ProbationPeriod>({
  type: PROBATION_PERIOD,
  label: "Probation period",
  scopes: ["none", "entity", "branch"],
  schema: probationPeriodSchema,
  defaults: PROBATION_PERIOD_DEFAULTS,
  describe: describeProbation,
});

// `employee_id_format` — how employee codes are written (spec 33; consumed by spec 34, which generates the codes).
// A code is `<prefix><separator><number padded to padLength>`, e.g. EMP-0042. `startAt` is the first number used.
// `allowManualCodes` lets HR type a code instead; with no published version, typed codes are always allowed (spec 34).
import { z } from "zod";
import { registerPolicyType } from "../registry.js";

export const EMPLOYEE_ID_FORMAT = "employee_id_format";

export const employeeIdFormatSchema = z.strictObject({
  schemaVersion: z.literal(1),
  prefix: z
    .string()
    .trim()
    .max(10, "Prefix must be 10 characters or fewer")
    .regex(/^[A-Za-z0-9]*$/, "Prefix can use letters and digits only")
    .meta({ title: "Prefix", description: "Letters at the start of every code, e.g. EMP. Leave empty for numbers only." }),
  separator: z
    .string()
    .max(1, "Separator must be a single character")
    .regex(/^[-_./]?$/, "Separator can be - _ . / or empty")
    .meta({ title: "Separator", description: "Between the prefix and the number, e.g. a dash. Leave empty for none." }),
  padLength: z
    .number({ message: "Enter how many digits the number has" })
    .int("Digits must be a whole number")
    .min(1, "Use at least 1 digit")
    .max(10, "Use at most 10 digits")
    .meta({ title: "Digits", description: "The number is padded with zeros to this length, e.g. 4 gives 0042." }),
  startAt: z
    .number({ message: "Enter the first number" })
    .int("The first number must be a whole number")
    .min(1, "The first number must be at least 1")
    .max(999_999_999, "The first number is too large")
    .meta({ title: "First number", description: "The first number issued under this format." }),
  // Added by spec 34. Optional so the versions published before it still parse as schemaVersion 1; absent means "no".
  allowManualCodes: z
    .boolean()
    .optional()
    .meta({ title: "Allow typed codes", description: "Let HR type a code instead of taking the next generated one." }),
});

export type EmployeeIdFormat = z.infer<typeof employeeIdFormatSchema>;

export const EMPLOYEE_ID_FORMAT_DEFAULTS: EmployeeIdFormat = {
  schemaVersion: 1,
  prefix: "EMP",
  separator: "-",
  padLength: 4,
  startAt: 1,
  allowManualCodes: false,
};

/** The code for sequence number `sequence` under `format`. */
export const formatEmployeeId = (format: EmployeeIdFormat, sequence: number): string =>
  `${format.prefix}${format.separator}${String(sequence).padStart(format.padLength, "0")}`;

registerPolicyType<EmployeeIdFormat>({
  type: EMPLOYEE_ID_FORMAT,
  label: "Employee ID format",
  // Company-wide, or its own format per legal entity or branch. No groups: employee groups are not a concept yet.
  scopes: ["none", "entity", "branch"],
  schema: employeeIdFormatSchema,
  defaults: EMPLOYEE_ID_FORMAT_DEFAULTS,
  describe: (config) => `Codes look like ${formatEmployeeId(config, config.startAt)}`,
});

// Who may pick optional (restricted) holidays (spec 48). A registered policy type, so eligibility is versioned,
// effective-dated, audited and lock-checked by the policy engine (spec 33) like every other rule, and narrowed by its
// scopes (company, legal entity, branch; most specific wins). HOW MANY optional holidays an eligible employee may pick
// is the calendar's `optionalAllowance`; this type only says WHO.
//
// `all` (the default, and what applies when nothing is published) = every employee the calendar applies to.
// `selected` = only employees whose department OR designation on the holiday's date is listed. These are the tenant's
// own department and designation records; no employee group or classification is invented here. Nothing about any
// company's groups is written in code: a tenant publishes its own version.
import { z } from "zod";
import { registerPolicyType } from "../registry.js";

export const OPTIONAL_HOLIDAY_ELIGIBILITY = "optional_holiday_eligibility";

const idList = z.array(z.string().trim().min(1).max(100)).max(500);

export const optionalHolidayEligibilitySchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    eligible: z.enum(["all", "selected"]),
    departmentIds: idList,
    designationIds: idList,
  })
  .superRefine((config, ctx) => {
    const listed = config.departmentIds.length + config.designationIds.length;
    if (config.eligible === "all" && listed > 0) {
      ctx.addIssue({ code: "custom", path: ["eligible"], message: "Choose \"selected\" to limit optional holidays to departments or designations, or clear the lists" });
    }
    if (config.eligible === "selected" && listed === 0) {
      ctx.addIssue({ code: "custom", path: ["departmentIds"], message: "Select at least one department or designation, or make every employee eligible" });
    }
    for (const key of ["departmentIds", "designationIds"] as const) {
      if (new Set(config[key]).size !== config[key].length) ctx.addIssue({ code: "custom", path: [key], message: "Each item can be listed once" });
    }
  });

export type OptionalHolidayEligibility = z.infer<typeof optionalHolidayEligibilitySchema>;

export const OPTIONAL_HOLIDAY_ELIGIBILITY_DEFAULTS: OptionalHolidayEligibility = {
  schemaVersion: 1,
  eligible: "all",
  departmentIds: [],
  designationIds: [],
};

/** Is an employee with this department and designation (on the date asked about) eligible under `config`? */
export const isEligibleForOptionalHolidays = (
  config: OptionalHolidayEligibility,
  placement: { departmentId: string | null; designationId: string | null },
): boolean =>
  config.eligible === "all" ||
  (placement.departmentId !== null && config.departmentIds.includes(placement.departmentId)) ||
  (placement.designationId !== null && config.designationIds.includes(placement.designationId));

registerPolicyType<OptionalHolidayEligibility>({
  type: OPTIONAL_HOLIDAY_ELIGIBILITY,
  label: "Optional holiday eligibility",
  scopes: ["none", "entity", "branch"],
  schema: optionalHolidayEligibilitySchema,
  defaults: OPTIONAL_HOLIDAY_ELIGIBILITY_DEFAULTS,
  describe: (config) =>
    config.eligible === "all"
      ? "Every employee may pick optional holidays"
      : `Only ${config.departmentIds.length} department(s) and ${config.designationIds.length} designation(s) may pick optional holidays`,
  checkReferences: async (db, config) => {
    if (config.departmentIds.length > 0) {
      const found = await db.department.findMany({ where: { id: { in: config.departmentIds } }, select: { id: true } });
      if (found.length !== config.departmentIds.length) return { field: "config.departmentIds", message: "Choose departments from your company" };
    }
    if (config.designationIds.length > 0) {
      const found = await db.designation.findMany({ where: { id: { in: config.designationIds } }, select: { id: true } });
      if (found.length !== config.designationIds.length) return { field: "config.designationIds", message: "Choose designations from your company" };
    }
    return null;
  },
});

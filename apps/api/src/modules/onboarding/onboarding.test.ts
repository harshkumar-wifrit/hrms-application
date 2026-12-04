import { describe, expect, it } from "vitest";
import {
  ONBOARDING_MATCH_PRIORITY,
  onboardingTemplateCreateSchema,
  onboardingTemplateItemsSchema,
  joiningStatutorySchema,
  type TaskView,
} from "@hrms/shared";
import { joiningStateOf } from "../../lib/onboarding/joining-access.js";
import { hasJoined } from "./joining-service.js";
import { getPolicyType } from "../../lib/policy/registry.js";
import { PROBATION_PERIOD, PROBATION_PERIOD_DEFAULTS, describeProbation } from "../../lib/policy/types/probation-period.js";
import { compareTasks } from "../../lib/tasks/tasks.js";
import { addMonthsToIso, probationEndFor } from "./probation.js";
import { formClosesOn, VERIFY_FIELD_PERMISSION, verifyPermissionsOf } from "./joining-items.js";
import { itemDates } from "./template-service.js";

describe("spec 46 — pre-joining access rule (decision 46-1)", () => {
  const today = "2026-12-03";
  it("a joining date after today is pre_joining, whatever HR has done", () => {
    expect(joiningStateOf({ joiningDate: "2026-12-10", joiningStatus: "pending", today })).toBe("pre_joining");
    expect(joiningStateOf({ joiningDate: "2026-12-10", joiningStatus: "confirmed", today })).toBe("pre_joining");
    // A future join event with no joining row (defence in depth) is still restricted.
    expect(joiningStateOf({ joiningDate: "2026-12-10", joiningStatus: null, today })).toBe("pre_joining");
  });
  it("an unconfirmed joiner stays restricted on and after day one", () => {
    expect(joiningStateOf({ joiningDate: today, joiningStatus: "pending", today })).toBe("awaiting_confirmation");
    expect(joiningStateOf({ joiningDate: "2026-11-01", joiningStatus: "pending", today })).toBe("awaiting_confirmation");
  });
  it("a cancelled joining is cancelled, before or after the date", () => {
    expect(joiningStateOf({ joiningDate: "2026-12-10", joiningStatus: "cancelled", today })).toBe("cancelled");
    expect(joiningStateOf({ joiningDate: "2026-11-01", joiningStatus: "cancelled", today })).toBe("cancelled");
  });
  it("a confirmed joiner, and every employee who never had a joining, has full access from the date", () => {
    expect(joiningStateOf({ joiningDate: today, joiningStatus: "confirmed", today })).toBe("full");
    expect(joiningStateOf({ joiningDate: "2024-01-15", joiningStatus: null, today })).toBe("full");
    expect(joiningStateOf({ joiningDate: null, joiningStatus: null, today })).toBe("full");
  });
});

describe("spec 46 — a joined employee's joining cannot be cancelled", () => {
  const today = "2026-12-03";
  it("only a confirmed joining whose date has come counts as joined", () => {
    expect(hasJoined("confirmed", today, today)).toBe(true);
    expect(hasJoined("confirmed", "2026-11-01", today)).toBe(true);
    expect(hasJoined("confirmed", "2026-12-10", today)).toBe(false);
    expect(hasJoined("pending", "2026-11-01", today)).toBe(false);
    expect(hasJoined("cancelled", "2026-11-01", today)).toBe(false);
  });
});

describe("spec 46 — probation_period policy (W-4 step 6)", () => {
  it("is registered with the company-wide, entity and branch scopes and invents no duration", () => {
    const definition = getPolicyType(PROBATION_PERIOD)!;
    expect(definition.scopes).toEqual(["none", "entity", "branch"]);
    expect(PROBATION_PERIOD_DEFAULTS.length).toBe(0);
    expect(describeProbation(PROBATION_PERIOD_DEFAULTS)).toMatch(/Not configured/);
    expect(definition.schema.safeParse({ schemaVersion: 1, length: 6, unit: "months" }).success).toBe(true);
    expect(definition.schema.safeParse({ schemaVersion: 1, length: 90, unit: "days" }).success).toBe(true);
    expect(definition.schema.safeParse({ schemaVersion: 1, length: 6, unit: "weeks" }).success).toBe(false);
  });

  it("test 7: a 6-month probation from 10 Dec 2026 ends on 9 Jun 2027", () => {
    expect(probationEndFor("2026-12-10", { schemaVersion: 1, length: 6, unit: "months" })).toBe("2027-06-09");
  });
  it("counts days from the joining date (90 days from 1 Jan ends 31 Mar)", () => {
    expect(probationEndFor("2027-01-01", { schemaVersion: 1, length: 90, unit: "days" })).toBe("2027-03-31");
  });
  it("ends a month-end joiner on the target month's last day (31 Jan + 1 month → 28 Feb)", () => {
    expect(probationEndFor("2027-01-31", { schemaVersion: 1, length: 1, unit: "months" })).toBe("2027-02-28");
    expect(probationEndFor("2028-01-31", { schemaVersion: 1, length: 1, unit: "months" })).toBe("2028-02-29");
  });
  it("sets no date for length 0 (not configured)", () => {
    expect(probationEndFor("2026-12-10", PROBATION_PERIOD_DEFAULTS)).toBeNull();
  });
  it("adds calendar months with the day clamped", () => {
    expect(addMonthsToIso("2026-08-31", 6)).toBe("2027-02-28");
    expect(addMonthsToIso("2026-12-10", 1)).toBe("2027-01-10");
  });
});

describe("spec 46 — onboarding templates (ONB-002)", () => {
  it("test 1: due dates are relative to the joining date (−3 days → 7 Dec, day 0 → 10 Dec), reminders before them", () => {
    expect(itemDates({ dueOffsetDays: -3, reminderLeadDays: 2 }, "2026-12-10")).toEqual({ dueDate: "2026-12-07", reminderOn: "2026-12-05" });
    expect(itemDates({ dueOffsetDays: 0, reminderLeadDays: 0 }, "2026-12-10")).toEqual({ dueDate: "2026-12-10", reminderOn: null });
  });
  it("prefers designation, then department, then legal entity, then the company-wide template", () => {
    const order = Object.entries(ONBOARDING_MATCH_PRIORITY).sort((a, b) => b[1] - a[1]).map(([type]) => type);
    expect(order).toEqual(["designation", "department", "entity", "all"]);
  });
  it("validates items: owner types, offsets, lead time, unique keys", () => {
    const item = { key: "laptop", title: "Prepare laptop", description: null, owner: { type: "role", roleId: "r1" }, dueOffsetDays: -3, reminderLeadDays: 2 };
    expect(onboardingTemplateItemsSchema.safeParse([item]).success).toBe(true);
    expect(onboardingTemplateItemsSchema.safeParse([item, item]).success).toBe(false);
    expect(onboardingTemplateItemsSchema.safeParse([{ ...item, owner: { type: "team" } }]).success).toBe(false);
    expect(onboardingTemplateItemsSchema.safeParse([{ ...item, dueOffsetDays: 400 }]).success).toBe(false);
    expect(onboardingTemplateItemsSchema.safeParse([{ ...item, reminderLeadDays: -1 }]).success).toBe(false);
  });
  it("a company-wide template names no target; the others name one", () => {
    expect(onboardingTemplateCreateSchema.safeParse({ name: "All", matchType: "all", matchId: null }).success).toBe(true);
    expect(onboardingTemplateCreateSchema.safeParse({ name: "All", matchType: "all", matchId: "x" }).success).toBe(false);
    expect(onboardingTemplateCreateSchema.safeParse({ name: "Eng", matchType: "department", matchId: null }).success).toBe(false);
  });
});

describe("spec 46 — joining form (ONB-001)", () => {
  it("closes joiningFormDays after the joining date", () => {
    expect(formClosesOn("2026-12-10", 30)).toBe("2027-01-09");
  });
  it("keeps the field permissions: verifying bank, identity numbers or dependents needs the group's write permission", () => {
    expect(VERIFY_FIELD_PERMISSION).toEqual({ bank: "field:bank:write", statutory: "field:statutory_id:write", dependents: "field:medical:write" });
  });
  it("verifying or returning a protected item needs its read permission as well as its write, and a document needs document:view", () => {
    expect(verifyPermissionsOf("bank")).toEqual(["field:bank:read", "field:bank:write"]);
    expect(verifyPermissionsOf("statutory")).toEqual(["field:statutory_id:read", "field:statutory_id:write"]);
    expect(verifyPermissionsOf("dependents")).toEqual(["field:medical:read", "field:medical:write"]);
    expect(verifyPermissionsOf("document:doc_1")).toEqual(["document:view"]);
    expect(verifyPermissionsOf("personal")).toEqual([]);
  });
  it("accepts each identity type once", () => {
    expect(joiningStatutorySchema.safeParse({ items: [{ type: "pan", idNumber: "ABCDE1234F" }, { type: "pan", idNumber: "ABCDE1234G" }] }).success).toBe(false);
  });
});

describe("spec 46 — My tasks order (TSK-006)", () => {
  const view = (title: string, dueDate: string | null, overdue: boolean) => ({ title, dueDate, overdue }) as TaskView;
  it("lists overdue first, then by due date, undated last", () => {
    const sorted = [view("c", null, false), view("b", "2026-12-20", false), view("a", "2026-11-01", true), view("d", "2026-12-05", false)].sort(compareTasks);
    expect(sorted.map((task) => task.title)).toEqual(["a", "d", "b", "c"]);
  });
});

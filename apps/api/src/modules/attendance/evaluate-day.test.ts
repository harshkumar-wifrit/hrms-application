import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { attendanceRulesSchema } from "../../lib/policy/types/attendance-rules.js";
import { evaluateDay, isConfiguredWeeklyOff } from "./evaluate-day.js";
import { evaluateDayCases, standardInput } from "./evaluate-day.cases.js";

describe("Spec 50 fixed attendance cases", () => {
  it("requires a fixed expected result for every case", () => {
    expect(evaluateDayCases.length).toBeGreaterThanOrEqual(30);
    expect(evaluateDayCases.every((testCase) => testCase.expected && Object.keys(testCase.expected).length > 0)).toBe(true);
  });

  it.each(evaluateDayCases)("$name", ({ input, expected }) => {
    const result = evaluateDay(input);
    const { detailIncludes, ...resultFields } = expected;
    expect(result).toMatchObject(resultFields);
    if (detailIncludes) expect(result.explanation.detail.join("\n")).toContain(detailIncludes);
  });

  it("recognizes monthly second and fourth Saturday patterns without a separate evaluator", () => {
    const rules = attendanceRulesSchema.parse({
      ...standardInput().rules.config,
      weeklyOffMode: "monthly_pattern",
      weeklyOffDays: [],
      monthlyOffPatterns: ["second_saturday", "fourth_saturday"],
    });
    expect(isConfiguredWeeklyOff("2026-02-14", rules)).toBe(true);
    expect(isConfiguredWeeklyOff("2026-02-28", rules)).toBe(true);
    expect(isConfiguredWeeklyOff("2026-02-21", rules)).toBe(false);
  });

  it("rejects half-day thresholds above full-day thresholds and inconsistent weekly-off settings", () => {
    expect(attendanceRulesSchema.safeParse({ ...standardInput().rules.config, halfDayMinutes: 500 }).success).toBe(false);
    expect(attendanceRulesSchema.safeParse({ ...standardInput().rules.config, weeklyOffDays: [] }).success).toBe(false);
  });

  it("imports neither Prisma nor a system clock", () => {
    const source = readFileSync(new URL("./evaluate-day.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/@prisma\/client|generated\/prisma|PrismaClient/);
    expect(source).not.toMatch(/Date\.now\s*\(/);
  });

  it("is deterministic for identical inputs", () => {
    const input = standardInput();
    expect(evaluateDay(input)).toEqual(evaluateDay(input));
  });
});

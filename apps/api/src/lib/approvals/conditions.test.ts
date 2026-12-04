// Spec 37 — the pure rules of the approval engine: step conditions (APR-001), what a payload may carry, and the chain
// step schema the API stores and spec 39's form shares.
import { describe, expect, it } from "vitest";
import { approvalChainStepSchema, approvalChainStepsSchema, rejectSchema, sendBackSchema } from "@hrms/shared";
import { ApprovalPayloadError, cleanPayload, conditionMatches, describeCondition, requestTypeLabel } from "./conditions.js";

describe("APR-001 step conditions", () => {
  it("no condition always applies", () => {
    expect(conditionMatches(undefined, {})).toBe(true);
  });

  it("amount > 50,000: 60,000 matches, 50,000 and 10,000 do not (PRD §6.2 acceptance)", () => {
    const condition = { field: "amount", op: "gt", value: 50000 } as const;
    expect(conditionMatches(condition, { amount: 60000 })).toBe(true);
    expect(conditionMatches(condition, { amount: 50000 })).toBe(false);
    expect(conditionMatches(condition, { amount: 10000 })).toBe(false);
  });

  it("compares numbers as numbers, a numeric string included", () => {
    expect(conditionMatches({ field: "amount", op: "gte", value: 100 }, { amount: "100" })).toBe(true);
    expect(conditionMatches({ field: "amount", op: "lt", value: 9 }, { amount: "10" })).toBe(false);
    expect(conditionMatches({ field: "days", op: "lte", value: 3 }, { days: 3 })).toBe(true);
    expect(conditionMatches({ field: "amount", op: "eq", value: 5 }, { amount: "5" })).toBe(true);
  });

  it("a field the request does not carry, or a value that is not a number, never matches an ordering", () => {
    expect(conditionMatches({ field: "amount", op: "gt", value: 1 }, {})).toBe(false);
    expect(conditionMatches({ field: "amount", op: "gt", value: 1 }, { amount: null })).toBe(false);
    expect(conditionMatches({ field: "amount", op: "gt", value: 1 }, { amount: "lots" })).toBe(false);
    expect(conditionMatches({ field: "amount", op: "neq", value: 1 }, {})).toBe(false);
  });

  it("equality on text and booleans: branch = X", () => {
    expect(conditionMatches({ field: "branchId", op: "eq", value: "b-1" }, { branchId: "b-1" })).toBe(true);
    expect(conditionMatches({ field: "branchId", op: "neq", value: "b-1" }, { branchId: "b-2" })).toBe(true);
    expect(conditionMatches({ field: "urgent", op: "eq", value: true }, { urgent: true })).toBe(true);
    expect(conditionMatches({ field: "urgent", op: "eq", value: true }, { urgent: false })).toBe(false);
  });

  it("reads as words in the history", () => {
    expect(describeCondition({ field: "amount", op: "gt", value: 50000 })).toBe("amount > 50000");
    expect(requestTypeLabel("profile_change")).toBe("profile change");
  });
});

describe("the payload never carries a protected field", () => {
  it("keeps flat strings, numbers, booleans and nulls", () => {
    expect(cleanPayload({ amount: 60000, reason: "Travel", urgent: false, note: null })).toEqual({ amount: 60000, reason: "Travel", urgent: false, note: null });
  });

  it.each(["salary", "bank", "statutory_id", "medical", "disciplinary"])("refuses the field group name %s", (name) => {
    expect(() => cleanPayload({ [name]: "x" })).toThrow(ApprovalPayloadError);
  });

  it("refuses nested values, bad names and oversized values", () => {
    expect(() => cleanPayload({ nested: { a: 1 } })).toThrow(/string, number, boolean or null/);
    expect(() => cleanPayload({ "bad name": 1 })).toThrow(/not a valid/);
    expect(() => cleanPayload({ text: "x".repeat(501) })).toThrow(/longer than/);
    expect(() => cleanPayload({ amount: Number.NaN })).toThrow(/finite/);
  });
});

describe("chain step schema", () => {
  it("accepts the PRD example: reporting manager, then finance above 50,000", () => {
    const parsed = approvalChainStepsSchema.safeParse([
      { kind: "reporting_manager" },
      { kind: "role", roleCode: "finance_executive", condition: { field: "amount", op: "gt", value: 50000 }, slaHours: 48 },
    ]);
    expect(parsed.success).toBe(true);
  });

  it("a role step names a role, a person step names a person, only a manager step has a level", () => {
    expect(approvalChainStepSchema.safeParse({ kind: "role" }).error?.issues[0]?.path).toEqual(["roleCode"]);
    expect(approvalChainStepSchema.safeParse({ kind: "user" }).error?.issues[0]?.path).toEqual(["userId"]);
    expect(approvalChainStepSchema.safeParse({ kind: "role", roleCode: "x", level: 2 }).success).toBe(false);
    expect(approvalChainStepSchema.safeParse({ kind: "reporting_manager", level: 2 }).success).toBe(true);
  });

  it("refuses an empty chain and unknown keys", () => {
    expect(approvalChainStepsSchema.safeParse([]).success).toBe(false);
    expect(approvalChainStepSchema.safeParse({ kind: "reporting_manager", autoApprove: true }).success).toBe(false);
  });
});

describe("APR-005 a rejection says why", () => {
  it("reject and send back need a comment; blank is not one", () => {
    expect(rejectSchema.safeParse({}).success).toBe(false);
    expect(rejectSchema.safeParse({ comment: "   " }).success).toBe(false);
    expect(rejectSchema.safeParse({ comment: "Duplicate claim" }).success).toBe(true);
    expect(sendBackSchema.safeParse({ comment: "" }).success).toBe(false);
  });
});

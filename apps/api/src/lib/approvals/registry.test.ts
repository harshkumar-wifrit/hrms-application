import { describe, expect, it } from "vitest";
import { isLowRiskApprovalType, registerApprovalOutcome } from "./registry.js";

const noOp = async () => undefined;

describe("approval request-type risk registration (APR-007)", () => {
  it("keeps unmarked request types out of bulk approval", () => {
    registerApprovalOutcome("test_profile_change", {
      onApproved: noOp,
      onRejected: noOp,
      onSentBack: noOp,
      onWithdrawn: noOp,
    });

    expect(isLowRiskApprovalType("test_profile_change")).toBe(false);
    expect(isLowRiskApprovalType("unknown_type")).toBe(false);
  });

  it("allows bulk approval only when the type opts in", () => {
    registerApprovalOutcome("test_low_risk", {
      onApproved: noOp,
      onRejected: noOp,
      onSentBack: noOp,
      onWithdrawn: noOp,
    }, { lowRisk: true });

    expect(isLowRiskApprovalType("test_low_risk")).toBe(true);
  });
});

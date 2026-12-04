import { describe, expect, it } from "vitest";
import type { ApprovalChainPreviewResponse, ApprovalChainStep } from "@hrms/shared";
import {
  applyApproverOption,
  approverLabel,
  approverOptionId,
  canPublishNow,
  CUSTOM_APPROVER,
  defaultNewStep,
  describeSequence,
  describeStep,
  formatSla,
  groupProblems,
  moveStep,
  publishBlockedReason,
  requestTypeTitle,
  resignationRuleProblem,
} from "./chain-format";

const preview = (overrides: Partial<ApprovalChainPreviewResponse> = {}): ApprovalChainPreviewResponse => ({
  requestType: "generic",
  source: "draft",
  requester: { userId: "u1", employeeId: "e1", name: "Sita" },
  steps: [],
  problems: [],
  canPublish: true,
  previewedAt: "2026-11-24T00:00:00.000Z",
  ...overrides,
});

describe("Spec 39 chain screen rules", () => {
  it("describes a finance step above a threshold the way the screen shows it", () => {
    const step: ApprovalChainStep = { kind: "role", roleCode: "finance_executive", condition: { field: "amount", op: "gt", value: 50000 } };
    expect(describeStep(step)).toBe("Role finance_executive, if amount > 50000");
  });

  it("describes manager levels and SLA", () => {
    expect(describeStep({ kind: "reporting_manager", level: 1 })).toBe("Reporting manager");
    expect(describeStep({ kind: "reporting_manager", level: 3, slaHours: 48 })).toBe("Manager 3 levels up (SLA 48 h)");
  });

  it("lists blocking problems before warnings", () => {
    const grouped = groupProblems([
      { code: "SELF_APPROVAL", severity: "warning", stepIndex: 0, message: "w" },
      { code: "NO_ELIGIBLE_APPROVER", severity: "blocking", stepIndex: 1, message: "b" },
    ]);
    expect(grouped.blocking.map((entry) => entry.code)).toEqual(["NO_ELIGIBLE_APPROVER"]);
    expect(grouped.warnings.map((entry) => entry.code)).toEqual(["SELF_APPROVAL"]);
  });

  it("allows publish only on a fresh draft preview with no blocking problem", () => {
    expect(canPublishNow(preview(), false)).toBe(true);
    expect(canPublishNow(preview(), true)).toBe(false);
    expect(canPublishNow(preview({ canPublish: false }), false)).toBe(false);
    expect(canPublishNow(preview({ source: "active" }), false)).toBe(false);
    expect(canPublishNow(null, false)).toBe(false);
  });

  it("explains why publish is blocked, starting with the first blocking problem", () => {
    expect(publishBlockedReason(null, false)).toMatch(/Preview/);
    expect(publishBlockedReason(preview(), true)).toMatch(/changed since/);
    expect(publishBlockedReason(preview({ source: "active" }), false)).toMatch(/Save a draft/);
    const blocked = preview({ canPublish: false, problems: [{ code: "NO_ELIGIBLE_APPROVER", severity: "blocking", stepIndex: 0, message: "Nobody holds it." }] });
    expect(publishBlockedReason(blocked, false)).toBe("Nobody holds it.");
    expect(publishBlockedReason(preview(), false)).toBeNull();
  });
});

describe("Simple approval workflow builder", () => {
  it("names the two request types the Policies page shows, and falls back for others", () => {
    expect(requestTypeTitle("profile_change")).toBe("Profile Change Approval");
    expect(requestTypeTitle("resignation")).toBe("Resignation Approval");
    expect(requestTypeTitle("leave_request", "leave request")).toBe("Leave request");
  });

  it("maps stored steps to friendly approvers and keeps anything else as custom", () => {
    expect(approverOptionId({ kind: "reporting_manager", level: 1 })).toBe("manager");
    expect(approverOptionId({ kind: "reporting_manager" })).toBe("manager");
    expect(approverOptionId({ kind: "reporting_manager", level: 2 })).toBe("manager_2");
    expect(approverOptionId({ kind: "reporting_manager", level: 3 })).toBe(CUSTOM_APPROVER);
    expect(approverOptionId({ kind: "department_head" })).toBe("department_head");
    expect(approverOptionId({ kind: "role", roleCode: "hr_admin" })).toBe("role:hr_admin");
    expect(approverOptionId({ kind: "role", roleCode: "regional_hr" })).toBe(CUSTOM_APPROVER);
    expect(approverOptionId({ kind: "user", userId: "u1" })).toBe(CUSTOM_APPROVER);
    expect(approverLabel({ kind: "role", roleCode: "hr_admin" })).toBe("HR Administrator");
    expect(approverLabel({ kind: "role", roleCode: "regional_hr" })).toBe("Role: regional_hr");
    expect(approverLabel({ kind: "reporting_manager", level: 4 })).toBe("Manager 4 levels up");
  });

  it("changing the approver keeps the step's time limit and condition, and drops the old kind's fields", () => {
    const step: ApprovalChainStep = { kind: "reporting_manager", level: 1, slaHours: 24, condition: { field: "amount", op: "gt", value: 5 } };
    expect(applyApproverOption(step, "role:hr_admin")).toEqual({ kind: "role", roleCode: "hr_admin", slaHours: 24, condition: { field: "amount", op: "gt", value: 5 } });
    expect(applyApproverOption({ kind: "role", roleCode: "hr_admin" }, "department_head")).toEqual({ kind: "department_head" });
    expect(applyApproverOption(step, "nonsense")).toBe(step);
  });

  it("requires an unconditional HR Administrator last for resignation only", () => {
    expect(resignationRuleProblem("resignation", [{ kind: "reporting_manager", level: 1 }])).not.toBeNull();
    expect(resignationRuleProblem("resignation", [{ kind: "reporting_manager" }, { kind: "role", roleCode: "hr_admin" }])).toBeNull();
    expect(resignationRuleProblem("resignation", [{ kind: "role", roleCode: "hr_admin", condition: { field: "x", op: "eq", value: 1 } }])).not.toBeNull();
    expect(resignationRuleProblem("resignation", [])).not.toBeNull();
    expect(resignationRuleProblem("profile_change", [{ kind: "reporting_manager", level: 1 }])).toBeNull();
  });

  it("describes the sequence in plain words with time limits", () => {
    expect(describeSequence([{ kind: "reporting_manager", level: 1, slaHours: 24 }, { kind: "role", roleCode: "hr_admin", slaHours: 48 }])).toEqual([
      "Employee submits the request.",
      "1. Reporting Manager reviews, within 1 day.",
      "2. HR Administrator reviews, within 2 days.",
      "3. Request is completed.",
    ]);
    expect(formatSla(undefined)).toBeNull();
    expect(formatSla(5)).toBe("5 hours");
  });

  it("adds the manager first, then HR, and reorders by swapping neighbours", () => {
    expect(defaultNewStep([])).toEqual({ kind: "reporting_manager", level: 1 });
    expect(defaultNewStep([{ kind: "reporting_manager", level: 1 }])).toEqual({ kind: "role", roleCode: "hr_admin" });
    expect(moveStep(["a", "b", "c"], 2, -1)).toEqual(["a", "c", "b"]);
    expect(moveStep(["a", "b"], 0, -1)).toEqual(["a", "b"]);
  });
});

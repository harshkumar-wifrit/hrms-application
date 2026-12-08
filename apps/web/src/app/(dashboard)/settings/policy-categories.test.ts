import { describe, expect, it } from "vitest";
import { layoutPolicyCategories } from "./policy-categories";

const keys = (layout: ReturnType<typeof layoutPolicyCategories>) =>
  layout.map(({ category, cards }) => ({
    category: category.id,
    cards: cards.map((card) => (card.kind === "policy" ? card.type : card.kind === "approval-chain" ? `approval:${card.requestType}` : card.kind)),
  }));

describe("layoutPolicyCategories", () => {
  it("groups the policy types and fixed cards under their categories, in order", () => {
    expect(keys(layoutPolicyCategories(["employee_id_format", "attendance_rules", "attendance_period", "notice_period", "probation_period"]))).toEqual([
      { category: "general", cards: ["employee_id_format"] },
      { category: "employment", cards: ["notice_period", "probation_period"] },
      { category: "approvals", cards: ["approval:profile_change", "approval:resignation"] },
      { category: "resignation", cards: ["exit-rules"] },
      { category: "management", cards: ["policy-history"] },
    ]);
  });

  it("drops a named policy card when the server did not return that type", () => {
    expect(keys(layoutPolicyCategories(["probation_period"]))).toContainEqual({ category: "employment", cards: ["probation_period"] });
    expect(keys(layoutPolicyCategories([])).map((section) => section.category)).toEqual(["approvals", "resignation", "management"]);
  });

  it("never lists attendance policies here: they moved to the sidebar", () => {
    const listed = keys(layoutPolicyCategories(["attendance_rules", "attendance_period"])).flatMap((section) => section.cards);
    expect(listed).not.toContain("attendance_rules");
    expect(listed).not.toContain("attendance_period");
    expect(listed).not.toContain("employee-groups");
  });

  it("shows a type it does not name under General policies rather than hiding it", () => {
    expect(keys(layoutPolicyCategories(["employee_id_format", "future_policy"]))[0]).toEqual({
      category: "general",
      cards: ["employee_id_format", "future_policy"],
    });
  });
});

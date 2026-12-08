import { describe, expect, it } from "vitest";
import { isNavLinkCurrent } from "./nav-current";

const POLICIES = "/attendance/policies";

describe("isNavLinkCurrent — sidebar highlight follows the open tab", () => {
  it("highlights only the tab named in the address bar", () => {
    expect(isNavLinkCurrent(`${POLICIES}?tab=shifts`, POLICIES, "?tab=shifts")).toBe(true);
    expect(isNavLinkCurrent(`${POLICIES}?tab=shifts`, POLICIES, "?tab=roster")).toBe(false);
    expect(isNavLinkCurrent(`${POLICIES}?tab=roster`, POLICIES, "?tab=roster")).toBe(true);
    expect(isNavLinkCurrent(`${POLICIES}?tab=roster`, POLICIES, "?tab=shifts")).toBe(false);
  });

  it("a tab link is not current on another page or with no tab open", () => {
    expect(isNavLinkCurrent(`${POLICIES}?tab=roster`, "/attendance/policies/rules", "?tab=roster")).toBe(false);
    expect(isNavLinkCurrent(`${POLICIES}?tab=roster`, POLICIES, "")).toBe(false);
  });

  it("a link without a tab is current on its path alone", () => {
    expect(isNavLinkCurrent("/attendance/policies/rules", "/attendance/policies/rules", "")).toBe(true);
    expect(isNavLinkCurrent("/attendance/policies/rules", "/attendance/policies/period", "")).toBe(false);
  });
});

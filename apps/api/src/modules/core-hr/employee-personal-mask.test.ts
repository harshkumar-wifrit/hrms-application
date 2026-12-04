// Spec 42 (D3a): the redacted personal profile. The rule is that no set value leaves in clear text, and that the shape says only
// whether a value exists, never what it is.
import { describe, expect, it } from "vitest";
import type { EmployeePersonal } from "@hrms/shared";
import { maskPersonalProfile } from "./employee-personal-mask.js";

const FULL: EmployeePersonal = {
  dateOfBirth: "1992-05-14",
  gender: "female",
  personalEmail: "priya.personal@example.test",
  maritalStatus: "married",
  nationality: "Indian",
  currentAddress: { line1: "12 Lake Road", line2: "Flat 4", city: "Pune", state: "Maharashtra", postalCode: "411001", country: "India" },
  permanentAddress: { line1: "7 Temple Street", line2: null, city: "Nagpur", state: "Maharashtra", postalCode: "440001", country: "India" },
} as EmployeePersonal;

const RAW_VALUES = ["1992-05-14", "priya.personal@example.test", "Indian", "12 Lake Road", "Flat 4", "Pune", "411001", "7 Temple Street", "Nagpur", "440001", "India", "Maharashtra", "female", "married"];

describe("maskPersonalProfile", () => {
  it("leaks no set value in clear text, anywhere in the output", () => {
    const serialised = JSON.stringify(maskPersonalProfile(FULL));
    for (const raw of RAW_VALUES) expect(serialised).not.toContain(raw);
  });

  it("keeps the shape: a set value reads as the redaction mark, an unset one stays null", () => {
    const masked = maskPersonalProfile(FULL);
    expect(masked.dateOfBirth).toBe("••••••");
    expect(masked.personalEmail).toBe("••••••");
    expect(masked.nationality).toBe("••••••");
    expect(masked.currentAddress).toEqual({ line1: "••••••", line2: "••••••", city: "••••••", state: "••••••", postalCode: "••••••", country: "••••••" });
    // An absent second line stays absent, so the viewer still learns it was not filled in.
    expect(masked.permanentAddress?.line2).toBeNull();
  });

  it("withholds the enum-typed values entirely (a mark cannot stand in for a choice)", () => {
    const masked = maskPersonalProfile(FULL);
    expect(masked.gender).toBeNull();
    expect(masked.maritalStatus).toBeNull();
  });

  it("leaves nothing set where the profile holds nothing", () => {
    const empty: EmployeePersonal = { dateOfBirth: null, gender: null, personalEmail: null, maritalStatus: null, nationality: null, fatherName: null, currentAddress: null, permanentAddress: null };
    expect(maskPersonalProfile(empty)).toEqual(empty);
  });
});

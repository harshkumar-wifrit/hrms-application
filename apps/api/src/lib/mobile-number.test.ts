// The mobile-number rule every save path shares (EMP-006 / SSP-001): Indian and international numbers with optional
// spaces, hyphens or brackets, 7 to 15 digits, a `+` only at the start. Stored as typed (trimmed); blank is no number.
import { describe, expect, it } from "vitest";
import { employeePersonalInputSchema, employeeInputSchema, selfServicePhoneSchema } from "@hrms/shared";

// The rule is shared by the directory form, the personal section and the self-service route; test it through them.
const phoneOk = (value: string): boolean => employeePersonalInputSchema.safeParse({ phone: value }).success;
const phoneParse = (value: string | null | undefined) => employeePersonalInputSchema.parse({ phone: value }).phone;

describe("mobile number rule", () => {
  it.each(["+91 98450 12345", "9845012345", "+91-98450-12345", "(022) 2345 6789", "+44 20 7946 0958", "+1 (415) 555-0100", "+971501234567"])(
    "accepts %s",
    (value) => {
      expect(phoneOk(value)).toBe(true);
    },
  );

  it.each(["98450-abc", "+91 12", "+9+1 98450 12345", "98450 12345 67890 12345 6", "call me", "+91 98450 12345 ext 2"])(
    "rejects %s",
    (value) => {
      expect(phoneOk(value)).toBe(false);
    },
  );

  it("treats blank and missing as no number, and trims what is kept", () => {
    expect(phoneParse("   ")).toBeNull();
    expect(phoneParse(null)).toBeNull();
    expect(phoneParse("  +91 98450 12345  ")).toBe("+91 98450 12345");
  });

  it("the personal section leaves a phone out of the save when it is not sent", () => {
    const parsed = employeePersonalInputSchema.parse({ nationality: "Indian" });
    expect(parsed.phone).toBeUndefined();
  });

  it("the personal section keeps a sent number and rejects a malformed one on the phone field", () => {
    expect(employeePersonalInputSchema.parse({ phone: "+91 98450 12345" }).phone).toBe("+91 98450 12345");
    const bad = employeePersonalInputSchema.safeParse({ phone: "98450-abc" });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.path).toEqual(["phone"]);
  });

  it("the self-service route requires the key, so a request without it cannot clear the number by accident", () => {
    expect(selfServicePhoneSchema.safeParse({}).success).toBe(false);
    expect(selfServicePhoneSchema.parse({ phone: null }).phone).toBeNull();
    expect(selfServicePhoneSchema.safeParse({ phone: "call me" }).success).toBe(false);
  });

  it("the directory form uses the same rule", () => {
    const base = {
      code: "EMP-1", name: "Asha", joinedAt: "2026-01-01", legalEntityId: "le1", email: null,
    };
    expect(employeeInputSchema.safeParse({ ...base, phone: "+91 98450 12345" }).success).toBe(true);
    expect(employeeInputSchema.safeParse({ ...base, phone: "98450-abc" }).success).toBe(false);
  });
});

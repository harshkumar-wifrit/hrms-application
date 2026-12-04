// The onboarding submission's rules, without a database: the directory fields, the bank section validated as a
// whole once it is started, identifier formats per type, one identifier of each type, and which field groups a
// submission writes (the permission pre-check reads exactly that list).
import { describe, expect, it } from "vitest";
import { employeeOnboardingInputSchema, type EmployeeOnboardingFormInput } from "@hrms/shared";
import { onboardingWriteGroups } from "./employee-onboarding-sections.js";

const base = (): EmployeeOnboardingFormInput => ({
  employee: { name: "Asha Iyer", joinedAt: "2026-12-01", legalEntityId: "le-1", email: null, phone: null, status: "active" },
  personal: null,
  disabilityStatus: null,
  bank: null,
  statutoryIds: [],
});

describe("employee onboarding submission", () => {
  it("accepts a directory-only submission: every other section is optional", () => {
    const parsed = employeeOnboardingInputSchema.parse(base());
    expect(parsed.bank).toBeNull();
    expect(parsed.personal).toBeNull();
    expect(parsed.statutoryIds).toEqual([]);
    expect(onboardingWriteGroups(parsed)).toEqual([]);
  });

  it("refuses a started bank section with the required field named, all parts validated together", () => {
    const result = employeeOnboardingInputSchema.safeParse({
      ...base(),
      bank: { accountNumber: "12", ifsc: "HDFC0001234", bankName: "HDFC Bank", holderName: "Asha Iyer", effectiveFrom: "2026-12-01" },
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["bank", "accountNumber"]);
  });

  it("accepts a complete bank section with branch details and an account type", () => {
    const parsed = employeeOnboardingInputSchema.parse({
      ...base(),
      bank: {
        accountNumber: "501 002 345 678",
        ifsc: "hdfc0001234",
        bankName: "HDFC Bank",
        holderName: "Asha Iyer",
        effectiveFrom: "2026-12-01",
        bankBranch: "Indiranagar",
        bankBranchAddress: null,
        accountType: "current",
      },
    });
    expect(parsed.bank).toMatchObject({ accountNumber: "501002345678", ifsc: "HDFC0001234", accountType: "current" });
  });

  it("checks each identifier against its own format and normalises it", () => {
    const badPan = employeeOnboardingInputSchema.safeParse({ ...base(), statutoryIds: [{ type: "pan", idNumber: "ABCDE12345" }] });
    expect(badPan.success).toBe(false);

    const pan = employeeOnboardingInputSchema.parse({ ...base(), statutoryIds: [{ type: "pan", idNumber: "abcde-1234 f", expiresOn: "2030-01-01" }] });
    expect(pan.statutoryIds[0]).toEqual({ type: "pan", idNumber: "ABCDE1234F", expiresOn: null });
  });

  it("keeps a passport expiry and drops it for other types", () => {
    const passport = employeeOnboardingInputSchema.parse({ ...base(), statutoryIds: [{ type: "passport", idNumber: "a1234567", expiresOn: "2031-06-30" }] });
    expect(passport.statutoryIds[0]).toMatchObject({ type: "passport", idNumber: "A1234567", expiresOn: "2031-06-30" });
  });

  it("allows each identifier type once", () => {
    const result = employeeOnboardingInputSchema.safeParse({
      ...base(),
      statutoryIds: [
        { type: "pan", idNumber: "ABCDE1234F" },
        { type: "pan", idNumber: "ABCDE1234G" },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("reports the field groups a submission writes, from the sections it actually carries", () => {
    const parsed = employeeOnboardingInputSchema.parse({
      ...base(),
      personal: { fatherName: "Ramesh Iyer" },
      disabilityStatus: "Hearing, 30%",
      bank: { accountNumber: "501002345678", ifsc: "HDFC0001234", bankName: "HDFC Bank", holderName: "Asha Iyer", effectiveFrom: "2026-12-01" },
      statutoryIds: [{ type: "uan", idNumber: "100012345678" }],
    });
    expect(onboardingWriteGroups(parsed).sort()).toEqual(["bank", "medical", "statutory_id"]);
  });
});

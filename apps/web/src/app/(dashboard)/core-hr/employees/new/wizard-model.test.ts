import { describe, expect, it } from "vitest";
import {
  EMPTY_ADDRESS_DRAFT,
  EMPTY_FORM,
  bankStarted,
  buildOnboardingPayload,
  errorsForStep,
  firstErrorStep,
  maskLast,
  resolveCurrentAddress,
  serverFieldKey,
  validateWizard,
  type AddressDraft,
  type WizardForm,
} from "./wizard-model";

const OPTIONS = { codeGenerated: false, acknowledgement: null };

/** A form that passes step 1 and needs nothing else. */
const basic = (overrides: Partial<WizardForm> = {}): WizardForm => ({
  ...EMPTY_FORM,
  name: "Asha Rao",
  joinedAt: "2026-12-01",
  legalEntityId: "entity-1",
  ...overrides,
});

const address: AddressDraft = {
  line1: "12 MG Road",
  line2: "",
  city: "Pune",
  state: "Maharashtra",
  postalCode: "411001",
  country: "India",
};

describe("bank section: all or nothing", () => {
  it("is not started, and not sent, while every bank field is empty", () => {
    const form = basic();
    expect(bankStarted(form)).toBe(false);
    expect(buildOnboardingPayload(form, OPTIONS).bank).toBeNull();
    expect(validateWizard(form, OPTIONS)).toEqual({});
  });

  it("is started by any one bank field, and then requires the core four", () => {
    const form = basic({ bankName: "HDFC Bank" });
    expect(bankStarted(form)).toBe(true);
    const errors = validateWizard(form, OPTIONS);
    expect(errors.holderName).toBeDefined();
    expect(errors.accountNumber).toBeDefined();
    expect(errors.ifsc).toBeDefined();
    expect(errors.bankName).toBeUndefined();
    // Every bank error belongs to the payment step, not to basic details.
    expect(errorsForStep(errors, 4)).toEqual(errors);
    expect(errorsForStep(errors, 1)).toEqual({});
  });

  it("accepts a complete account and defaults the salary start to the joining date", () => {
    const form = basic({ holderName: "Asha Rao", bankName: "HDFC Bank", accountNumber: "123456789012", ifsc: "hdfc0001234" });
    expect(validateWizard(form, OPTIONS)).toEqual({});
    const bank = buildOnboardingPayload(form, OPTIONS).bank;
    expect(bank).toMatchObject({ holderName: "Asha Rao", ifsc: "hdfc0001234", effectiveFrom: "2026-12-01", accountType: null });
  });

  it("keeps branch and account type optional on their own", () => {
    const form = basic({ holderName: "Asha Rao", bankName: "HDFC Bank", accountNumber: "123456789012", ifsc: "HDFC0001234", bankBranch: "", accountType: "savings" });
    expect(validateWizard(form, OPTIONS)).toEqual({});
    expect(buildOnboardingPayload(form, OPTIONS).bank).toMatchObject({ accountType: "savings" });
  });
});

describe("step placement of errors", () => {
  it("sends a bad PAN back to the personal step", () => {
    const errors = validateWizard(basic({ pan: "NOTAPAN" }), OPTIONS);
    expect(errors.pan).toBeDefined();
    expect(firstErrorStep(errors)).toBe(3);
  });

  it("reports a missing name on step 1 and nothing on the salary step", () => {
    const errors = validateWizard({ ...basic(), name: "" }, OPTIONS);
    expect(errors.name).toBeDefined();
    expect(firstErrorStep(errors)).toBe(1);
    expect(errorsForStep(errors, 2)).toEqual({});
  });

  it("maps a server field back to the wizard's own key", () => {
    expect(serverFieldKey("email")).toBe("workEmail");
    expect(serverFieldKey("phone")).toBe("mobile");
    expect(serverFieldKey("holderName")).toBe("holderName");
    expect(serverFieldKey("somethingElse")).toBeNull();
    expect(serverFieldKey(undefined)).toBeNull();
  });
});

describe("masking for the preview", () => {
  it("shows only the last four characters of a PAN", () => {
    expect(maskLast("ABCDE1234F")).toBe("••••••234F");
  });

  it("shows only the last four digits of an account number", () => {
    expect(maskLast("123456789012")).toBe("••••••••9012");
  });

  it("masks a short value completely and an empty one to nothing", () => {
    expect(maskLast("1234")).toBe("••••");
    expect(maskLast("   ")).toBe("");
  });
});

describe("same as permanent address", () => {
  it("copies the permanent address when ticked, as a new object", () => {
    const current: AddressDraft = { ...EMPTY_ADDRESS_DRAFT, line1: "Old" };
    const resolved = resolveCurrentAddress(true, address, current);
    expect(resolved).toEqual(address);
    expect(resolved).not.toBe(address);
  });

  it("keeps the typed current address when not ticked", () => {
    const current: AddressDraft = { ...EMPTY_ADDRESS_DRAFT, line1: "Office" };
    expect(resolveCurrentAddress(false, address, current)).toBe(current);
  });

  it("sends the copy as the current address on submit", () => {
    const form = basic({ permanent: address, sameAsPermanent: true, current: EMPTY_ADDRESS_DRAFT });
    const personal = buildOnboardingPayload(form, OPTIONS).personal;
    expect(personal?.currentAddress).toMatchObject({ line1: "12 MG Road", city: "Pune" });
    expect(personal?.permanentAddress).toMatchObject({ line1: "12 MG Road" });
  });
});

describe("payload", () => {
  it("sends empty sections as null and no identifiers", () => {
    const payload = buildOnboardingPayload(basic(), OPTIONS);
    expect(payload.personal).toBeNull();
    expect(payload.bank).toBeNull();
    expect(payload.disabilityStatus).toBeNull();
    expect(payload.statutoryIds).toEqual([]);
  });

  it("puts PAN and UAN in the statutory list, and disability at the top level", () => {
    const payload = buildOnboardingPayload(basic({ pan: "ABCDE1234F", uan: "100200300400", disabilityStatus: " None " }), OPTIONS);
    expect(payload.statutoryIds).toEqual([
      { type: "pan", idNumber: "ABCDE1234F", expiresOn: null },
      { type: "uan", idNumber: "100200300400", expiresOn: null },
    ]);
    expect(payload.disabilityStatus).toBe("None");
  });

  it("leaves a generated code null when the format forbids typing one", () => {
    const payload = buildOnboardingPayload(basic({ employeeCode: "TYPED-1" }), { codeGenerated: true, acknowledgement: null });
    expect(payload.employee).toMatchObject({ code: null });
  });
});

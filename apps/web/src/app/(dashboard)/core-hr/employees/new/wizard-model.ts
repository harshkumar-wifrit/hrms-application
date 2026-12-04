// The Add Employee wizard's form model: what the five steps hold, how they become the one onboarding request, which
// step each error belongs to, and how sensitive values are masked for the preview. Pure, so the rules are unit-tested
// without rendering. Nothing here is persisted: the form lives in component state only (no storage, no URL).
import {
  employeeOnboardingInputSchema,
  EmployeeStatus,
  type EmployeeOnboardingFormInput,
  type EmployeeAddress,
} from "@hrms/shared";
import type { ManagerChoice } from "../manager-combobox";

export type StepNumber = 1 | 2 | 3 | 4 | 5;

export const STEPS: readonly { number: StepNumber; title: string }[] = [
  { number: 1, title: "Basic details" },
  { number: 2, title: "Salary details" },
  { number: 3, title: "Personal details" },
  { number: 4, title: "Payment information" },
  { number: 5, title: "Preview & save" },
];

export type AddressDraft = { line1: string; line2: string; city: string; state: string; postalCode: string; country: string };

export const EMPTY_ADDRESS_DRAFT: AddressDraft = { line1: "", line2: "", city: "", state: "", postalCode: "", country: "India" };

export type WizardForm = {
  // Step 1 — basic details
  name: string;
  employeeCode: string;
  joinedAt: string;
  workEmail: string;
  mobile: string;
  gender: string;
  legalEntityId: string;
  branchId: string;
  departmentId: string;
  designationId: string;
  manager: ManagerChoice | null;
  costCentreId: string;
  status: EmployeeStatus;
  uan: string;
  // Step 3 — personal details
  fatherName: string;
  dateOfBirth: string;
  pan: string;
  personalEmail: string;
  disabilityStatus: string;
  maritalStatus: string;
  nationality: string;
  permanent: AddressDraft;
  current: AddressDraft;
  sameAsPermanent: boolean;
  // Step 4 — payment information
  holderName: string;
  bankName: string;
  bankBranch: string;
  bankBranchAddress: string;
  accountNumber: string;
  ifsc: string;
  accountType: string;
  /** Salary start date for the account. Left empty, it is the joining date. */
  effectiveFrom: string;
};

export const EMPTY_FORM: WizardForm = {
  name: "",
  employeeCode: "",
  joinedAt: "",
  workEmail: "",
  mobile: "",
  gender: "",
  legalEntityId: "",
  branchId: "",
  departmentId: "",
  designationId: "",
  manager: null,
  costCentreId: "",
  status: EmployeeStatus.Active,
  uan: "",
  fatherName: "",
  dateOfBirth: "",
  pan: "",
  personalEmail: "",
  disabilityStatus: "",
  maritalStatus: "",
  nationality: "",
  permanent: EMPTY_ADDRESS_DRAFT,
  current: EMPTY_ADDRESS_DRAFT,
  sameAsPermanent: false,
  holderName: "",
  bankName: "",
  bankBranch: "",
  bankBranchAddress: "",
  accountNumber: "",
  ifsc: "",
  accountType: "",
  effectiveFrom: "",
};

/** The keys a field error may sit under: the form's own names, plus `current.*` / `permanent.*` for address parts. */
export type FieldKey =
  | keyof Omit<WizardForm, "permanent" | "current" | "manager" | "sameAsPermanent">
  | "manager"
  | `current.${keyof AddressDraft}`
  | `permanent.${keyof AddressDraft}`
  | "duplicateReason";
export type WizardErrors = Partial<Record<FieldKey, string>>;

/** Which step a field lives on, so a failed save can send the user back to the step with the problem. */
const STEP_OF: Partial<Record<FieldKey, StepNumber>> = {
  name: 1,
  employeeCode: 1,
  joinedAt: 1,
  workEmail: 1,
  mobile: 1,
  gender: 1,
  legalEntityId: 1,
  branchId: 1,
  departmentId: 1,
  designationId: 1,
  costCentreId: 1,
  status: 1,
  uan: 1,
  fatherName: 3,
  dateOfBirth: 3,
  pan: 3,
  personalEmail: 3,
  disabilityStatus: 3,
  maritalStatus: 3,
  nationality: 3,
  holderName: 4,
  bankName: 4,
  bankBranch: 4,
  bankBranchAddress: 4,
  accountNumber: 4,
  ifsc: 4,
  accountType: 4,
  effectiveFrom: 4,
};

export const stepOfField = (key: FieldKey): StepNumber => {
  if (key.startsWith("current.") || key.startsWith("permanent.")) return 3;
  if (key === "manager") return 1;
  return STEP_OF[key] ?? 1;
};

// ─── Bank section: all or nothing ───────────────────────────────────────────────────────────────

const nonEmpty = (value: string): boolean => value.trim() !== "";

/** The bank section counts as started once any of its fields is filled in. Until then it is not sent at all. */
export const bankStarted = (form: WizardForm): boolean =>
  [form.holderName, form.bankName, form.bankBranch, form.bankBranchAddress, form.accountNumber, form.ifsc, form.accountType].some(nonEmpty);

/** Required once started. Branch, branch address and account type are optional. */
export const BANK_REQUIRED_FIELDS = ["holderName", "bankName", "accountNumber", "ifsc"] as const satisfies readonly FieldKey[];

// ─── Address ────────────────────────────────────────────────────────────────────────────────────

/** Wholly empty is "no address"; a partly filled one goes to the schema, which names the missing parts. */
export const addressInput = (address: AddressDraft): EmployeeAddress | null => {
  const filled = [address.line1, address.line2, address.city, address.state, address.postalCode].some(nonEmpty);
  if (!filled) return null;
  return {
    line1: address.line1.trim(),
    line2: address.line2.trim() === "" ? null : address.line2.trim(),
    city: address.city.trim(),
    state: address.state.trim(),
    postalCode: address.postalCode.trim(),
    country: address.country.trim(),
  } as EmployeeAddress;
};

/**
 * The current address for submission. With "same as permanent" ticked it is a copy of the permanent address, taken
 * when saving, so later edits to the permanent address carry over. Always a new object.
 */
export const resolveCurrentAddress = (sameAsPermanent: boolean, permanent: AddressDraft, current: AddressDraft): AddressDraft =>
  sameAsPermanent ? { ...permanent } : current;

// ─── Masking for the preview ────────────────────────────────────────────────────────────────────

/** Only the last `visible` characters, the rest as bullets. Short values are fully masked. */
export const maskLast = (value: string, visible = 4): string => {
  const text = value.trim();
  if (text === "") return "";
  if (text.length <= visible) return "•".repeat(text.length);
  return `${"•".repeat(text.length - visible)}${text.slice(-visible)}`;
};

// ─── The one request ────────────────────────────────────────────────────────────────────────────

export type PayloadOptions = {
  /** The code is generated by the server (a format that forbids typing one). */
  codeGenerated: boolean;
  /** Set after a duplicate warning, with the reason the user gave. */
  acknowledgement: { reason: string } | null;
};

/**
 * The body of `POST /api/core-hr/employees/onboarding`. An empty section is sent as null so the server writes nothing
 * for it; a started bank section is sent whole (the schema reports the missing required parts).
 */
export const buildOnboardingPayload = (form: WizardForm, options: PayloadOptions): EmployeeOnboardingFormInput => {
  const personalFilled = [form.gender, form.dateOfBirth, form.personalEmail, form.maritalStatus, form.nationality, form.fatherName].some(nonEmpty)
    || addressInput(form.permanent) !== null
    || addressInput(resolveCurrentAddress(form.sameAsPermanent, form.permanent, form.current)) !== null;

  const statutoryIds: EmployeeOnboardingFormInput["statutoryIds"] = [];
  if (nonEmpty(form.pan)) statutoryIds.push({ type: "pan", idNumber: form.pan, expiresOn: null });
  if (nonEmpty(form.uan)) statutoryIds.push({ type: "uan", idNumber: form.uan, expiresOn: null });

  return {
    employee: {
      code: options.codeGenerated || !nonEmpty(form.employeeCode) ? null : form.employeeCode.trim(),
      name: form.name,
      email: form.workEmail,
      phone: form.mobile,
      joinedAt: form.joinedAt,
      departmentId: form.departmentId || null,
      designationId: form.designationId || null,
      legalEntityId: form.legalEntityId,
      branchId: form.branchId || null,
      costCentreId: form.costCentreId || null,
      managerId: form.manager?.id ?? null,
      status: form.status,
      ...(options.acknowledgement ? { acknowledgeDuplicate: true, duplicateReason: options.acknowledgement.reason } : {}),
    },
    personal: personalFilled
      ? {
          dateOfBirth: form.dateOfBirth || null,
          gender: form.gender || null,
          personalEmail: form.personalEmail,
          maritalStatus: form.maritalStatus || null,
          nationality: form.nationality,
          fatherName: form.fatherName,
          currentAddress: addressInput(resolveCurrentAddress(form.sameAsPermanent, form.permanent, form.current)),
          permanentAddress: addressInput(form.permanent),
        }
      : null,
    disabilityStatus: nonEmpty(form.disabilityStatus) ? form.disabilityStatus.trim() : null,
    bank: bankStarted(form)
      ? {
          holderName: form.holderName,
          bankName: form.bankName,
          bankBranch: form.bankBranch,
          bankBranchAddress: form.bankBranchAddress,
          accountNumber: form.accountNumber,
          ifsc: form.ifsc,
          accountType: form.accountType || null,
          // The salary start date defaults to the joining date when left empty.
          effectiveFrom: nonEmpty(form.effectiveFrom) ? form.effectiveFrom : form.joinedAt,
        }
      : null,
    statutoryIds,
  } as EmployeeOnboardingFormInput;
};

// ─── Validation: the server's schema, with errors placed on the form's fields ──────────────────

/** Server field names (the schema's keys) → the wizard's keys, where they differ. */
const EMPLOYEE_KEY: Record<string, FieldKey> = {
  code: "employeeCode",
  name: "name",
  email: "workEmail",
  phone: "mobile",
  joinedAt: "joinedAt",
  departmentId: "departmentId",
  designationId: "designationId",
  legalEntityId: "legalEntityId",
  branchId: "branchId",
  costCentreId: "costCentreId",
  managerId: "manager",
  status: "status",
};

const PERSONAL_KEYS = new Set<string>(["dateOfBirth", "gender", "personalEmail", "maritalStatus", "nationality", "fatherName"]);
const BANK_KEYS = new Set<string>(["holderName", "bankName", "bankBranch", "bankBranchAddress", "accountNumber", "ifsc", "accountType", "effectiveFrom"]);

/**
 * Runs the same schema the server runs over the whole payload and files each message under the wizard's own field.
 * An error with no matching field is kept under `duplicateReason` or the first step, never dropped.
 */
export const validateWizard = (form: WizardForm, options: PayloadOptions): WizardErrors => {
  const payload = buildOnboardingPayload(form, options);
  const parsed = employeeOnboardingInputSchema.safeParse(payload);
  if (parsed.success) return {};

  const errors: WizardErrors = {};
  for (const issue of parsed.error.issues) {
    const [section, ...rest] = issue.path.map(String);
    let key: FieldKey | null = null;
    if (section === "employee" && rest[0]) key = EMPLOYEE_KEY[rest[0]] ?? null;
    else if (section === "personal" && rest[0] === "currentAddress" && rest[1]) key = `current.${rest[1]}` as FieldKey;
    else if (section === "personal" && rest[0] === "permanentAddress" && rest[1]) key = `permanent.${rest[1]}` as FieldKey;
    else if (section === "personal" && rest[0] && PERSONAL_KEYS.has(rest[0])) key = rest[0] as FieldKey;
    else if (section === "bank" && rest[0] && BANK_KEYS.has(rest[0])) key = rest[0] as FieldKey;
    else if (section === "disabilityStatus") key = "disabilityStatus";
    else if (section === "statutoryIds") {
      const index = Number(rest[0]);
      const type = Number.isInteger(index) ? payload.statutoryIds?.[index]?.type : undefined;
      key = type === "uan" ? "uan" : "pan";
    }
    errors[key ?? "name"] ??= issue.message;
  }
  return errors;
};

/** The first step that holds an error, or null when none does. */
export const firstErrorStep = (errors: WizardErrors): StepNumber | null => {
  const keys = Object.keys(errors) as FieldKey[];
  if (keys.length === 0) return null;
  return keys.map(stepOfField).sort((a, b) => a - b)[0] ?? null;
};

/** Errors that belong to one step only. */
export const errorsForStep = (errors: WizardErrors, step: StepNumber): WizardErrors =>
  Object.fromEntries(Object.entries(errors).filter(([key]) => stepOfField(key as FieldKey) === step)) as WizardErrors;

/** Errors the server sent back, mapped onto the wizard's keys so the message lands on the right field. */
export const serverFieldKey = (field: string | undefined): FieldKey | null => {
  if (!field) return null;
  const mapped = EMPLOYEE_KEY[field];
  if (mapped) return mapped;
  if (PERSONAL_KEYS.has(field) || BANK_KEYS.has(field)) return field as FieldKey;
  return null;
};

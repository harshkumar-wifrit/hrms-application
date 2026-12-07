import { z } from "zod";
import { calendarDate, optionalPhone, optionalText } from "./common.ts";
import { duplicateAcknowledgementSchema, type EmployeeListItem } from "./employees.ts";

// The sections of the employee record beyond the directory fields (spec 34, EMP-001/005/006). Each section is saved on
// its own route with its own audit row, so each has its own schema here, shared by the form and the API.

// ─── Choices ─────────────────────────────────────────────────────────────────────────────────────

export const GENDERS = ["female", "male", "non_binary", "prefer_not_to_say"] as const;
export type Gender = (typeof GENDERS)[number];
export const GENDER_LABELS: Record<Gender, string> = {
  female: "Female",
  male: "Male",
  non_binary: "Non-binary",
  prefer_not_to_say: "Prefer not to say",
};

export const MARITAL_STATUSES = ["single", "married", "divorced", "widowed", "separated", "prefer_not_to_say"] as const;
export type MaritalStatus = (typeof MARITAL_STATUSES)[number];
export const MARITAL_STATUS_LABELS: Record<MaritalStatus, string> = {
  single: "Single",
  married: "Married",
  divorced: "Divorced",
  widowed: "Widowed",
  separated: "Separated",
  prefer_not_to_say: "Prefer not to say",
};

export const EDUCATION_LEVELS = ["secondary", "higher_secondary", "diploma", "graduate", "postgraduate", "doctorate", "other"] as const;
export type EducationLevel = (typeof EDUCATION_LEVELS)[number];
export const EDUCATION_LEVEL_LABELS: Record<EducationLevel, string> = {
  secondary: "Secondary (10th)",
  higher_secondary: "Higher secondary (12th)",
  diploma: "Diploma",
  graduate: "Graduate",
  postgraduate: "Postgraduate",
  doctorate: "Doctorate",
  other: "Other",
};

/** Aadhaar is not collected until legal review says otherwise (PRD §11). */
export const STATUTORY_ID_TYPES = ["pan", "uan", "passport"] as const;
export type StatutoryIdType = (typeof STATUTORY_ID_TYPES)[number];
export const STATUTORY_ID_LABELS: Record<StatutoryIdType, string> = { pan: "PAN", uan: "UAN", passport: "Passport" };

/** What a number of each type looks like once normalised (upper case, spaces and dashes removed). */
const STATUTORY_ID_FORMATS: Record<StatutoryIdType, { pattern: RegExp; message: string }> = {
  pan: { pattern: /^[A-Z]{5}[0-9]{4}[A-Z]$/, message: "Enter a PAN like ABCDE1234F" },
  uan: { pattern: /^[0-9]{12}$/, message: "A UAN is 12 digits" },
  passport: { pattern: /^[A-Z][0-9]{7}$/, message: "Enter a passport number like A1234567" },
};

/** Upper case, no spaces or dashes — the form the number is stored, hashed and compared in. */
export const normaliseStatutoryId = (value: string): string => value.replace(/[\s-]/g, "").toUpperCase();

/** `null` when the number is valid for its type, else the message to show. */
export const statutoryIdError = (type: StatutoryIdType, value: string): string | null => {
  const format = STATUTORY_ID_FORMATS[type];
  return format.pattern.test(normaliseStatutoryId(value)) ? null : format.message;
};

// ─── Inputs ──────────────────────────────────────────────────────────────────────────────────────

const optionalDate = (message: string) =>
  z
    .string()
    .trim()
    .nullish()
    .transform((value) => (value ? value : null))
    .refine((value) => value === null || calendarDate.safeParse(value).success, { message });

const optionalEmail = (message: string) =>
  z
    .string()
    .trim()
    .toLowerCase()
    .max(254, "Email must be 254 characters or fewer")
    .nullish()
    .transform((value) => (value ? value : null))
    .refine((value) => value === null || z.email().safeParse(value).success, { message });

const optionalChoice = <T extends readonly [string, ...string[]]>(choices: T) =>
  z
    .enum(choices)
    .or(z.literal(""))
    .nullish()
    .transform((value) => (value ? value : null));

/** A structured address — the state matters for professional tax later, so it is never free text. */
export const addressSchema = z.object({
  line1: z.string().trim().min(1, "Enter the first line of the address").max(200, "Keep each line under 200 characters"),
  line2: optionalText(200, "Keep each line under 200 characters"),
  city: z.string().trim().min(1, "Enter the city").max(100, "City must be 100 characters or fewer"),
  state: z.string().trim().min(1, "Enter the state").max(100, "State must be 100 characters or fewer"),
  postalCode: z.string().trim().min(1, "Enter the postal code").max(20, "Postal code must be 20 characters or fewer"),
  country: z.string().trim().min(1, "Enter the country").max(100, "Country must be 100 characters or fewer"),
});
export type EmployeeAddress = z.infer<typeof addressSchema>;

export const employeePersonalInputSchema = z
  .object({
    dateOfBirth: optionalDate("Enter a valid date of birth"),
    gender: optionalChoice(GENDERS),
    personalEmail: optionalEmail("Enter a valid personal email"),
    maritalStatus: optionalChoice(MARITAL_STATUSES),
    nationality: optionalText(100, "Nationality must be 100 characters or fewer"),
    fatherName: optionalText(200, "Father's name must be 200 characters or fewer"),
    currentAddress: addressSchema.nullish().transform((value) => value ?? null),
    permanentAddress: addressSchema.nullish().transform((value) => value ?? null),
    // The mobile number lives on the directory row but is saved from this section too. Left out, it is untouched (a
    // wizard submission sends no phone); sent as blank, it clears the number.
    phone: optionalPhone.optional(),
  })
  .extend(duplicateAcknowledgementSchema.shape);
export type EmployeePersonalInput = z.infer<typeof employeePersonalInputSchema>;
export type EmployeePersonalFormInput = z.input<typeof employeePersonalInputSchema>;

const LIST_MAX = 20;
const yearSchema = z.number().int("Enter a year").min(1900, "Enter a year after 1900").max(2100, "Enter a year before 2100").nullish().transform((v) => v ?? null);

export const educationItemSchema = z
  .object({
    id: z.string().trim().min(1).optional(),
    level: z.enum(EDUCATION_LEVELS, { message: "Choose a level" }),
    institution: z.string().trim().min(1, "Enter the institution").max(200, "Institution must be 200 characters or fewer"),
    field: optionalText(200, "Field of study must be 200 characters or fewer"),
    yearFrom: yearSchema,
    yearTo: yearSchema,
    grade: optionalText(50, "Grade must be 50 characters or fewer"),
  })
  .refine((item) => item.yearFrom === null || item.yearTo === null || item.yearTo >= item.yearFrom, {
    message: "The end year is before the start year",
    path: ["yearTo"],
  });
export const educationInputSchema = z.object({
  items: z.array(educationItemSchema).max(LIST_MAX, `At most ${LIST_MAX} qualifications`),
});
export type EducationInput = z.infer<typeof educationInputSchema>;

const contactBase = {
  id: z.string().trim().min(1).optional(),
  name: z.string().trim().min(1, "Enter the name").max(200, "Name must be 200 characters or fewer"),
  relationship: z.string().trim().min(1, "Enter the relationship").max(50, "Relationship must be 50 characters or fewer"),
};

export const emergencyContactItemSchema = z.object({
  ...contactBase,
  phone: z.string().trim().min(1, "Enter a phone number").max(30, "Phone must be 30 characters or fewer"),
});
export const emergencyContactsInputSchema = z.object({
  items: z.array(emergencyContactItemSchema).max(LIST_MAX, `At most ${LIST_MAX} contacts`),
});
export type EmergencyContactsInput = z.infer<typeof emergencyContactsInputSchema>;

export const dependentItemSchema = z.object({
  ...contactBase,
  phone: optionalText(30, "Phone must be 30 characters or fewer"),
  dateOfBirth: optionalDate("Enter a valid date of birth"),
  isMedicalRelevant: z.boolean().nullish().transform((value) => value ?? null),
});
export const dependentsInputSchema = z.object({
  items: z.array(dependentItemSchema).max(LIST_MAX, `At most ${LIST_MAX} dependents`),
});
export type DependentsInput = z.infer<typeof dependentsInputSchema>;

const accountNumberSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/[\s-]/g, ""))
  .refine((value) => /^[0-9]{6,20}$/.test(value), { message: "An account number is 6 to 20 digits" });
const ifscSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .refine((value) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(value), { message: "Enter an IFSC like HDFC0001234" });

const bankCommon = {
  bankName: z.string().trim().min(1, "Enter the bank's name").max(100, "Bank name must be 100 characters or fewer"),
  holderName: z.string().trim().min(1, "Enter the account holder's name").max(200, "Name must be 200 characters or fewer"),
  effectiveFrom: z
    .string({ message: "Enter the date salary should start going here" })
    .trim()
    .refine((value) => calendarDate.safeParse(value).success, { message: "Enter the date salary should start going here" }),
};

/** Account type and branch details (the Add Employee wizard). Optional everywhere; the bank section is required only once started. */
export const ACCOUNT_TYPES = ["savings", "current"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = { savings: "Savings", current: "Current" };

const bankDetailsOptional = {
  bankBranch: optionalText(100, "Branch must be 100 characters or fewer"),
  bankBranchAddress: optionalText(300, "Branch address must be 300 characters or fewer"),
  accountType: optionalChoice(ACCOUNT_TYPES),
};

/** A new account. It becomes the primary one, and the previous primary account is marked replaced. */
export const bankAccountCreateSchema = z.object({ accountNumber: accountNumberSchema, ifsc: ifscSchema, ...bankCommon, ...bankDetailsOptional });
export type BankAccountCreateInput = z.infer<typeof bankAccountCreateSchema>;

/** A correction to an active account. The number and IFSC are only sent when they change: blank keeps the stored ones. */
export const bankAccountUpdateSchema = z.object({
  accountNumber: z
    .string()
    .trim()
    .nullish()
    .transform((value) => (value ? value.replace(/[\s-]/g, "") : null))
    .refine((value) => value === null || /^[0-9]{6,20}$/.test(value), { message: "An account number is 6 to 20 digits" }),
  ifsc: z
    .string()
    .trim()
    .nullish()
    .transform((value) => (value ? value.toUpperCase() : null))
    .refine((value) => value === null || /^[A-Z]{4}0[A-Z0-9]{6}$/.test(value), { message: "Enter an IFSC like HDFC0001234" }),
  ...bankCommon,
});
export type BankAccountUpdateInput = z.infer<typeof bankAccountUpdateSchema>;

/** One identifier of the type named in the path. The number's format is checked per type (`statutoryIdError`). */
export const statutoryIdInputSchema = z.object({
  idNumber: z.string().trim().min(1, "Enter the number").max(30, "The number is too long").transform(normaliseStatutoryId),
  expiresOn: optionalDate("Enter a valid expiry date"),
});
export type StatutoryIdInput = z.infer<typeof statutoryIdInputSchema>;

// ─── Responses ───────────────────────────────────────────────────────────────────────────────────

export type EmployeePersonal = {
  dateOfBirth: string | null;
  gender: Gender | null;
  personalEmail: string | null;
  maritalStatus: MaritalStatus | null;
  nationality: string | null;
  fatherName: string | null;
  currentAddress: EmployeeAddress | null;
  permanentAddress: EmployeeAddress | null;
};

export type EducationItem = {
  id: string;
  level: EducationLevel;
  institution: string;
  field: string | null;
  yearFrom: number | null;
  yearTo: number | null;
  grade: string | null;
};

export type EmergencyContactItem = { id: string; name: string; relationship: string; phone: string | null };

export type DependentItem = {
  id: string;
  name: string;
  relationship: string;
  phone: string | null;
  dateOfBirth: string | null;
  isMedicalRelevant: boolean | null;
};

export type BankAccountStatus = "active" | "pending" | "replaced" | "rejected" | "withdrawn";

export type BankAccountItem = {
  id: string;
  /** The full number with `field:bank:read`; otherwise only the last four, the rest replaced by bullets. */
  accountNumber: string;
  ifsc: string;
  accountLast4: string;
  bankName: string;
  holderName: string;
  isPrimary: boolean;
  status: BankAccountStatus;
  effectiveFrom: string;
  bankBranch: string | null;
  bankBranchAddress: string | null;
  accountType: AccountType | null;
};

export type StatutoryIdItem = {
  id: string;
  type: StatutoryIdType;
  /** The full number with `field:statutory_id:read`; otherwise only the last four. */
  idNumber: string;
  last4: string;
  expiresOn: string | null;
};

/** How a protected section reached the viewer. A section the viewer may not see is absent, not listed here. */
export type FieldVisibility = "full" | "masked";

/** Which sections the viewer may change, so the page offers only the edits the API will accept. */
export type EmployeeEditCapabilities = {
  core: boolean;
  /** The contract notice override (`resignation:manage` reach, never one's own record). Separate from `core`. */
  notice: boolean;
  personal: boolean;
  education: boolean;
  emergencyContacts: boolean;
  dependents: boolean;
  bank: boolean;
  statutory: boolean;
};

/**
 * One employee as the viewer may see them (spec 34, EMP-003). Every section below the directory fields is absent from
 * the JSON — the key itself, not an empty value — unless the viewer's roles reach it: the personal sections need
 * `employee:read-personal`, dependents `field:medical:read`, bank accounts `field:bank:read`, identifiers
 * `field:statutory_id:read` (the Auditor's `masked` scope shows the last four). The employee always sees their own,
 * with bank and identity numbers masked.
 */
export type EmployeeDetail = EmployeeListItem & {
  personal?: EmployeePersonal;
  education?: EducationItem[];
  emergencyContacts?: EmergencyContactItem[];
  dependents?: DependentItem[];
  /** Protected (`field:medical`): absent from the response unless the viewer may see the medical group. */
  disabilityStatus?: string | null;
  bankAccounts?: BankAccountItem[];
  statutoryIds?: StatutoryIdItem[];
  fieldVisibility: { bank?: FieldVisibility; statutory_id?: FieldVisibility; medical?: FieldVisibility };
  canEdit: EmployeeEditCapabilities;
  /** True when this is the viewer's own record (read-only here; changes go through self-service requests). */
  isSelf: boolean;
};

export type EmployeeDetailResponse = { item: EmployeeDetail };

/** Another employee a phone or email matched, named only by code and a masked name (EMP-006). */
export type DuplicateMatch = { code: string; maskedName: string; matchedOn: ("phone" | "email" | "personalEmail")[] };

/** `error.details` of a `409 DUPLICATE_SUSPECTED`. */
export type DuplicateSuspectedDetails = { matches: DuplicateMatch[] };

export const DUPLICATE_SUSPECTED = "DUPLICATE_SUSPECTED";

/** Where the new employee will sit and when they join: the ID format can differ per entity, branch and date. */
export const employeeCodePreviewQuerySchema = z.object({
  legalEntityId: z.string().trim().min(1, "Select a legal entity"),
  branchId: z
    .string()
    .trim()
    .nullish()
    .transform((value) => (value ? value : null)),
  joinedAt: z.string().trim().refine((value) => calendarDate.safeParse(value).success, { message: "Enter the date of joining" }),
});
export type EmployeeCodePreviewQuery = z.infer<typeof employeeCodePreviewQuerySchema>;

/**
 * What the add form shows in the code field: whether a code may be typed, and the next one the format would issue
 * (not reserved — another hire can take it first). `fromPolicy` is false when no ID format has been published.
 */
export type EmployeeCodePreview = { manualAllowed: boolean; nextCode: string; fromPolicy: boolean };

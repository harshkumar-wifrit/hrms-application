import { z } from "zod";
import { optionalText } from "./common.ts";
import { employeeInputSchema, type EmployeeListItem } from "./employees.ts";
import { bankAccountCreateSchema, employeePersonalInputSchema, statutoryIdError, normaliseStatutoryId, STATUTORY_ID_TYPES, type StatutoryIdType } from "./employee-record.ts";

// The Add Employee wizard's single submission. Every section is optional except the directory
// fields; a section that is present is written in the same transaction as the employee, or not at all.
//
// Disability status is protected (field:medical), so it is a separate section with its own permission check on the
// server. It is kept out of the personal section, whose visibility is `employee:read-personal`.

/** Free text until the tenant's disability categories are confirmed (open question for HR/legal). */
export const disabilityStatusSchema = optionalText(200, "Disability status must be 200 characters or fewer");

export const onboardingStatutoryIdSchema = z
  .object({
    type: z.enum(STATUTORY_ID_TYPES, { message: "Choose an identifier type" }),
    idNumber: z.string().trim().min(1, "Enter the number").max(30, "The number is too long"),
    expiresOn: z
      .string()
      .trim()
      .nullish()
      .transform((value) => (value ? value : null)),
  })
  .superRefine((item, ctx) => {
    const normalised = normaliseStatutoryId(item.idNumber);
    const error = statutoryIdError(item.type as StatutoryIdType, normalised);
    if (error) ctx.addIssue({ code: "custom", message: error, path: ["idNumber"] });
  })
  .transform((item) => ({ type: item.type, idNumber: normaliseStatutoryId(item.idNumber), expiresOn: item.type === "passport" ? item.expiresOn : null }));

/** A bank section is only validated as a whole: once any part is filled in, the required parts must be too. */
export const onboardingBankSchema = bankAccountCreateSchema;

export const employeeOnboardingInputSchema = z
  .object({
    employee: employeeInputSchema,
    personal: employeePersonalInputSchema.nullish().transform((value) => value ?? null),
    disabilityStatus: disabilityStatusSchema,
    bank: onboardingBankSchema.nullish().transform((value) => value ?? null),
    statutoryIds: z
      .array(onboardingStatutoryIdSchema)
      .max(STATUTORY_ID_TYPES.length, "Each identifier type may be entered once")
      .default([])
      .refine((items) => new Set(items.map((item) => item.type)).size === items.length, {
        message: "Each identifier type may be entered once",
      }),
  });

export type EmployeeOnboardingInput = z.infer<typeof employeeOnboardingInputSchema>;
export type EmployeeOnboardingFormInput = z.input<typeof employeeOnboardingInputSchema>;

/** The created employee, as the directory shows it. */
export type EmployeeOnboardingResponse = { item: EmployeeListItem };

/** Which sections a submission carries, for the permission pre-check and the audit summary. */
export const ONBOARDING_SECTIONS = ["personal", "disability", "bank", "statutory_id"] as const;
export type OnboardingSection = (typeof ONBOARDING_SECTIONS)[number];

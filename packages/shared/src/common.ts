import { z } from "zod";

export const optionalText = (max: number, tooLong: string) =>
  z
    .string()
    .trim()
    .max(max, tooLong)
    .nullish()
    .transform((value) => (value ? value : null));

/**
 * A mobile number as typed, Indian or international: an optional leading `+`, then digits with spaces, hyphens or
 * brackets between them, 7 to 15 digits (E.164 allows 15). Kept as the string the user typed, trimmed. Blank is no number.
 */
const MOBILE_PATTERN = /^\+?[\d\s()-]+$/;
export const MOBILE_ERROR = "Enter a valid mobile number, such as +91 98450 12345";
export const isMobileOrBlank = (value: string | null): boolean => {
  if (value === null) return true;
  const digits = value.replace(/\D/g, "").length;
  return MOBILE_PATTERN.test(value) && digits >= 7 && digits <= 15;
};

/** An optional mobile number (blank or missing is no number). */
export const optionalPhone = z
  .string()
  .trim()
  .max(30, "Phone must be 30 characters or fewer")
  .nullish()
  .transform((value) => (value ? value : null))
  .refine(isMobileOrBlank, MOBILE_ERROR);

export const optionalId = z
  .string()
  .trim()
  .nullish()
  .transform((value) => (value ? value : null));

/**
 * Why an access change is being made (PRD §7 rule 6). Required on every grant, revoke, template edit,
 * assignment and deactivation, and kept on the audit row.
 */
export const REASON_MAX_LENGTH = 500;
export const reasonSchema = z
  .string({ message: "Give a reason for this change" })
  .trim()
  .min(3, "Give a reason for this change (at least 3 characters)")
  .max(REASON_MAX_LENGTH, `Reason must be ${REASON_MAX_LENGTH} characters or fewer`);

export const calendarDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  // `toISOString` throws on an impossible date such as 2026-02-31, so check it is real first.
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
  });

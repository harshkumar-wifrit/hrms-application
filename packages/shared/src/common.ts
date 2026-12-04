import { z } from "zod";

export const optionalText = (max: number, tooLong: string) =>
  z
    .string()
    .trim()
    .max(max, tooLong)
    .nullish()
    .transform((value) => (value ? value : null));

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

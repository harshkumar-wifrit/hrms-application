// Duplicate detection on phone and email (spec 34, EMP-006, PRD §6.5). A match is a warning, not a stop: the save fails
// with `409 DUPLICATE_SUSPECTED` naming the other records by code and masked name, and goes through when sent again with
// `acknowledgeDuplicate: true` and a reason, which the audit row keeps. Identity numbers are the hard stop — their unique
// hash index lives with the statutory identifiers (employee-record-service.ts).
import { reasonSchema, type DuplicateMatch, type DuplicateSuspectedDetails } from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import type { TenantTransactionClient } from "../../lib/tenant-scope.js";

/** Every word but the last cut to its initial: "Priya Sharma" → "P**** Sharma". A single word keeps only its initial. */
export const maskPersonName = (name: string): string => {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const maskWord = (word: string): string => word.charAt(0) + "*".repeat(Math.max(word.length - 1, 1));
  if (words.length <= 1) return maskWord(words[0] ?? "");
  return [...words.slice(0, -1).map(maskWord), words[words.length - 1]].join(" ");
};

/** Digits only, compared on the last ten (a +91 or a leading 0 is the same number). Too short to mean anything → null. */
export const phoneKey = (phone: string | null | undefined): string | null => {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 6 ? digits.slice(-10) : null;
};

export type ContactProbe = {
  /** The record being edited, left out of its own matches. Null while creating. */
  employeeId: string | null;
  phone?: string | null;
  emails: readonly (string | null | undefined)[];
};

type Row = { code: string; name: string; phoneMatch: boolean; emailMatch: boolean; personalEmailMatch: boolean };

const MATCH_LIMIT = 5;

/** Other employees of the tenant sharing the phone or any of the emails. Row-level security keeps it to this tenant. */
export const findContactDuplicates = async (
  tx: Pick<TenantTransactionClient, "$queryRaw">,
  tenantId: string,
  probe: ContactProbe,
): Promise<DuplicateMatch[]> => {
  const phone = phoneKey(probe.phone);
  const emails = [...new Set(probe.emails.filter((email): email is string => Boolean(email)).map((email) => email.trim().toLowerCase()))];
  if (!phone && emails.length === 0) return [];

  const rows = await tx.$queryRaw<Row[]>`
    SELECT "code", "name",
      (${phone}::text IS NOT NULL AND right(regexp_replace(coalesce("phone", ''), '[^0-9]', '', 'g'), 10) = ${phone}::text) AS "phoneMatch",
      (lower(coalesce("email", '')) = ANY(${emails}::text[])) AS "emailMatch",
      (lower(coalesce("personalEmail", '')) = ANY(${emails}::text[])) AS "personalEmailMatch"
    FROM "Employee"
    WHERE "tenantId" = ${tenantId}
      AND "id" <> ${probe.employeeId ?? ""}
      AND (
        (${phone}::text IS NOT NULL AND right(regexp_replace(coalesce("phone", ''), '[^0-9]', '', 'g'), 10) = ${phone}::text)
        OR lower(coalesce("email", '')) = ANY(${emails}::text[])
        OR lower(coalesce("personalEmail", '')) = ANY(${emails}::text[])
      )
    ORDER BY "code"
    LIMIT ${MATCH_LIMIT}`;

  return rows.map((row) => ({
    code: row.code,
    maskedName: maskPersonName(row.name),
    matchedOn: [
      ...(row.phoneMatch ? (["phone"] as const) : []),
      ...(row.emailMatch ? (["email"] as const) : []),
      ...(row.personalEmailMatch ? (["personalEmail"] as const) : []),
    ],
  }));
};

export type DuplicateAcknowledgement = { acknowledgeDuplicate: boolean; duplicateReason: string | null };

/** What an acknowledged save records: the reason on the audit row and the codes it was saved despite. */
export type AcknowledgedDuplicates = { reason: string; codes: string } | null;

/**
 * Refuses a save that matches another employee unless the caller acknowledged it with a reason. Returns what the audit
 * row should carry when it was acknowledged, or null when nothing matched.
 */
export const checkContactDuplicates = async (
  tx: Pick<TenantTransactionClient, "$queryRaw">,
  tenantId: string,
  probe: ContactProbe,
  ack: DuplicateAcknowledgement,
): Promise<AcknowledgedDuplicates> => {
  const matches = await findContactDuplicates(tx, tenantId, probe);
  if (matches.length === 0) return null;

  if (!ack.acknowledgeDuplicate) {
    const first = matches[0]!;
    const details: DuplicateSuspectedDetails = { matches };
    throw new AppError(
      409,
      "DUPLICATE_SUSPECTED",
      `This looks like ${first.code}, ${first.maskedName}${matches.length > 1 ? ` and ${matches.length - 1} more` : ""}. ` +
        "Open that record, or confirm this is a different person and give a reason.",
      undefined,
      details,
    );
  }

  const reason = reasonSchema.safeParse(ack.duplicateReason ?? "");
  if (!reason.success) {
    throw new AppError(400, "VALIDATION_ERROR", reason.error.issues[0]?.message ?? "Give a reason", "duplicateReason");
  }
  return { reason: reason.data, codes: matches.map((match) => match.code).join(", ") };
};

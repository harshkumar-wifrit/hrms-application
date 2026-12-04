// What the `core-hr.import.commit` job (spec 41) carries and what it may say about a failure. Kept free of database
// imports so the rules are unit-tested on their own (import-commit-job.test.ts).
import { z } from "zod";
import { AppError } from "../../lib/errors.js";

export const importCommitJobPayloadSchema = z.object({
  batchId: z.string().min(1).max(100),
  mode: z.enum(["all_or_nothing", "partial"]),
  /** Who confirmed the commit: the audit actor, and whose permissions the commit runs with. */
  actorUserId: z.string().min(1).max(100),
});

export type ImportCommitJobPayload = z.output<typeof importCommitJobPayloadSchema>;

const NOTHING_IMPORTED = "Nothing was imported.";

// A refusal's own text is shown only when it is one of the import's own messages, which name nothing but fixed words
// and a row number ("Row 12 no longer passes employee validation."). Any other message — a field check such as
// "Code X is already used" — can quote a value from the file, so it is replaced by the column it concerns.
export const PERMISSION_REFUSAL = "The person who confirmed this import no longer has permission to import.";
const KNOWN_REFUSALS = new Set([
  "All rows must pass validation before an all-or-nothing import can commit.",
  "Manager dependencies could not be resolved; review the preview and try again.",
  "This import batch is not ready to commit",
  PERMISSION_REFUSAL,
]);
const ROW_REFUSAL = /^Row \d{1,5} no longer [a-z ,'’-]+\.$/;

/**
 * What the batch page and the NT-24 notice say about a failure: never row data, never a PAN, never a raw database
 * message (which can quote the offending value).
 */
export const summarizeImportFailure = (err: unknown, context?: { maxAttempts: number }): string => {
  if (err instanceof AppError && err.status < 500) {
    if (!err.field && (KNOWN_REFUSALS.has(err.message) || ROW_REFUSAL.test(err.message))) return `${err.message} ${NOTHING_IMPORTED}`;
    const where = err.field && /^[A-Za-z]{1,40}$/.test(err.field) ? ` on the ${err.field} column` : "";
    return `A row no longer passes validation${where}. Review the file, upload it again and retry. ${NOTHING_IMPORTED}`;
  }
  const attempts = context ? ` after ${context.maxAttempts} attempts` : "";
  return `The import could not be completed${attempts} because of a system error. Try again later, or contact support if it keeps failing. ${NOTHING_IMPORTED}`;
};

// The `core-hr.import.validate` job (spec 41 on spec 29): validates one uploaded batch in its tenant context. Registered
// in `jobs/handlers.ts`. Outcomes:
//   - validation completes → the batch is `validated` (its staged rows carry their results; audited);
//   - the batch is not in a validatable state (a rerun, or cancelled meanwhile) → nothing to do;
//   - a business refusal (AppError < 500) → retrying cannot help, so the batch is `failed` now and the uploader is told;
//   - anything else (a database error, the transaction's time limit) → the job throws and the queue retries it; after the
//     last attempt the dead-letter hook (`onDead`) marks the batch `failed` and tells the uploader.
// Safe to repeat: the validation and the failure both act only on a batch still `validating`, under its row lock.
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import type { DeadJobContext, JobContext } from "../../jobs/registry.js";
import { failImportBatch, previewImport } from "./import-service.js";
import { summarizeImportFailure } from "./import-commit-failure.js";

export const importValidationJobPayloadSchema = z.object({
  batchId: z.string().min(1).max(100),
});

export type ImportValidationJobPayload = z.output<typeof importValidationJobPayloadSchema>;

export const runImportValidationJob = async (payload: ImportValidationJobPayload, context: Pick<JobContext, "tenantId">): Promise<void> => {
  const tenantId = context.tenantId;
  if (!tenantId) throw new Error("An import validation job must belong to a tenant");

  const batch = await tenantPrisma.importBatch.findUnique({ where: { id: payload.batchId }, select: { status: true } });
  if (!batch || batch.status !== "validating") return;

  try {
    await previewImport(payload.batchId, tenantId);
  } catch (err) {
    if (err instanceof AppError && err.status < 500) {
      await failImportBatch(payload.batchId, summarizeImportFailure(err), "validating");
      return;
    }
    throw err;
  }
};

/** The dead-letter hook: the last attempt failed, so the batch is `failed` and the uploader is told. */
export const onImportValidationJobDead = async (payload: ImportValidationJobPayload, context: DeadJobContext): Promise<void> => {
  await failImportBatch(payload.batchId, summarizeImportFailure(new Error(context.error), { maxAttempts: context.maxAttempts }), "validating");
};

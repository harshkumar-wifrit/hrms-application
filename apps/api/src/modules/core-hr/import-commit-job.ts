// The `core-hr.import.commit` job (spec 41 on spec 29): commits a batch the uploader confirmed, in the batch's tenant
// context, as the person who confirmed it. Registered in `jobs/handlers.ts`.
//
// Outcomes:
//   - the commit transaction succeeds → the batch is `committed` (the per-batch and per-employee audit rows are
//     written inside that transaction, exactly as for the old synchronous commit);
//   - the commit is refused for a business reason (a row no longer passes a check, the person lost the permission)
//     → retrying cannot help, so the batch is `failed` now and the uploader is told (NT-24);
//   - anything else (a database error, the transaction's time limit) → the job throws and the queue retries it with
//     its backoff; after the last attempt the queue's dead-letter hook (`onDead`) marks the batch `failed` and tells
//     the uploader. The commit transaction rolled back each time, so nothing is committed on failure.
//
// Safe to repeat: the commit and the failure both act only on a batch that is still `committing`, under its row lock.
import { AppError } from "../../lib/errors.js";
import { resolveAccess } from "../../lib/access/access.js";
import { can } from "../../lib/access/rbac.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import type { DeadJobContext, JobContext } from "../../jobs/registry.js";
import { commitEmployeeImport, commitHistoryImport, commitLeaveOpeningImport, failImportBatch } from "./import-service.js";
import { PERMISSION_REFUSAL, summarizeImportFailure, type ImportCommitJobPayload } from "./import-commit-failure.js";

export { importCommitJobPayloadSchema } from "./import-commit-failure.js";

export const runImportCommitJob = async (payload: ImportCommitJobPayload, context: Pick<JobContext, "tenantId">): Promise<void> => {
  const tenantId = context.tenantId;
  if (!tenantId) throw new Error("An import commit job must belong to a tenant");

  const batch = await tenantPrisma.importBatch.findUnique({ where: { id: payload.batchId }, select: { status: true, kind: true } });
  // Already committed, failed or cancelled (a rerun), or not in this tenant at all: nothing to do.
  if (!batch || batch.status !== "committing") return;

  try {
    // Resolved now, not at request time: a role removed in between applies to the commit (fails closed).
    const user = await tenantPrisma.user.findUnique({ where: { id: payload.actorUserId }, select: { status: true } });
    const access = await resolveAccess(payload.actorUserId);
    if (!user || user.status === "disabled" || can(access, batch.kind === "leave_opening_balance" ? "leave:adjust" : "employee:import") === "none") {
      throw new AppError(403, "FORBIDDEN", PERMISSION_REFUSAL);
    }
    const ctx = { tenantId, actorUserId: payload.actorUserId, access };
    if (batch.kind === "employees") await commitEmployeeImport(payload.batchId, payload.mode, ctx);
    else if (batch.kind === "employment_history") await commitHistoryImport(payload.batchId, payload.mode, ctx);
    else await commitLeaveOpeningImport(payload.batchId, payload.mode, ctx);
  } catch (err) {
    // A business refusal will not change on a retry: fail the batch now (the transaction already rolled back).
    if (err instanceof AppError && err.status < 500) {
      await failImportBatch(payload.batchId, summarizeImportFailure(err));
      return;
    }
    throw err;
  }
};

/** The dead-letter hook: the last attempt failed, so the batch is `failed` and the uploader is told. */
export const onImportCommitJobDead = async (payload: ImportCommitJobPayload, context: DeadJobContext): Promise<void> => {
  await failImportBatch(payload.batchId, summarizeImportFailure(new Error(context.error), { maxAttempts: context.maxAttempts }));
};

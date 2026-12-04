// Staging retention for employee and history imports (spec 42, Phase 1 retention). The encrypted staged values of a
// batch are erased once their window has passed; the batch row, its counts, status and failure summary stay.
//
// Windows (owner decision, Phase 1 reconciliation D1):
//   - uploaded, validated, failed: 30 days after the last status change (`ImportBatch.stateChangedAt`).
//   - committed: 7 days after commit (`committedAt`), for the skipped rows only, which keep their values for the error
//     CSV. The valid rows of a committed batch are erased at commit, as before.
//   - cancelled, and successfully imported rows: erased at the transition itself (import-service), not here.
//   - validating, committing: never purged; they are being processed.
//
// The job `core-hr.import.staging-purge` runs daily in each tenant's context (RLS applies). For each due batch it locks
// the batch row, checks again that the batch is still due, erases its encrypted rows and writes one audit row, all in
// one transaction. A second run finds nothing left to erase and writes nothing, so the job is idempotent.
import { Prisma } from "../../generated/prisma/client.js";
import { SYSTEM_ACTOR, writeAudit } from "../../lib/audit.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";

export const OPEN_BATCH_RETENTION_DAYS = 30;
export const COMMITTED_SKIPPED_RETENTION_DAYS = 7;
export const IMPORT_STAGING_PURGE_ACTION = "employee.import.staging_purge";

const DAY_MS = 24 * 60 * 60 * 1000;

export type StagingPurgeCutoffs = {
  /** A batch in `uploaded`, `validated` or `failed` whose `stateChangedAt` is at or before this is due. */
  openBefore: Date;
  /** A `committed` batch whose `committedAt` is at or before this is due. */
  committedBefore: Date;
};

export const stagingPurgeCutoffs = (now: Date): StagingPurgeCutoffs => ({
  openBefore: new Date(now.getTime() - OPEN_BATCH_RETENTION_DAYS * DAY_MS),
  committedBefore: new Date(now.getTime() - COMMITTED_SKIPPED_RETENTION_DAYS * DAY_MS),
});

export type PurgeCandidate = {
  status: string;
  stateChangedAt: Date;
  committedAt: Date | null;
};

/**
 * Whether a batch's encrypted staging is due for erasure at `now`. Active states (`validating`, `committing`) are never
 * due, and neither is any state not listed here: a cancelled batch has already been erased at cancel.
 */
export const isStagingPurgeDue = (batch: PurgeCandidate, now: Date): boolean => {
  const cutoffs = stagingPurgeCutoffs(now);
  switch (batch.status) {
    case "uploaded":
    case "validated":
    case "failed":
      return batch.stateChangedAt.getTime() <= cutoffs.openBefore.getTime();
    case "committed":
      return batch.committedAt !== null && batch.committedAt.getTime() <= cutoffs.committedBefore.getTime();
    default:
      return false;
  }
};

/**
 * Erases one batch's encrypted rows if it is still due. Returns the number of rows erased (0 when nothing was due or
 * nothing was left). The batch row is locked first, so a commit or validation that has just started is either seen
 * (its status is active, nothing is erased) or it waits.
 */
const purgeBatch = (batchId: string, now: Date): Promise<number> =>
  tenantTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ImportBatch" WHERE "id" = ${batchId} FOR UPDATE`;
    const batch = await tx.importBatch.findUnique({ where: { id: batchId } });
    if (!batch || !isStagingPurgeDue(batch, now)) return 0;

    const erased = await tx.importRow.updateMany({
      where: { batchId, encryptedData: { not: Prisma.JsonNull } },
      data: { encryptedData: Prisma.JsonNull },
    });
    if (erased.count === 0) return 0;

    await writeAudit(tx, {
      tenantId: batch.tenantId,
      actorUserId: SYSTEM_ACTOR,
      action: IMPORT_STAGING_PURGE_ACTION,
      recordType: "ImportBatch",
      recordId: batchId,
      // Counts and the status only: never a row value, a field name or a PAN.
      diff: { stagedRows: { from: erased.count, to: 0 }, status: { from: batch.status, to: batch.status } },
    });
    return erased.count;
  });

export type StagingPurgeResult = { batchesPurged: number; rowsErased: number };

/** Runs the purge for the tenant whose context is active (the job runner sets it). */
export const purgeImportStaging = async (now: Date = new Date()): Promise<StagingPurgeResult> => {
  const { openBefore, committedBefore } = stagingPurgeCutoffs(now);
  const candidates = await tenantPrisma.importBatch.findMany({
    where: {
      OR: [
        { status: { in: ["uploaded", "validated", "failed"] }, stateChangedAt: { lte: openBefore } },
        { status: "committed", committedAt: { lte: committedBefore } },
      ],
    },
    select: { id: true },
  });

  const result: StagingPurgeResult = { batchesPurged: 0, rowsErased: 0 };
  for (const { id } of candidates) {
    const erased = await purgeBatch(id, now);
    if (erased > 0) {
      result.batchesPurged += 1;
      result.rowsErased += erased;
    }
  }
  return result;
};

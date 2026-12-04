// The scan of one uploaded document (spec 36), run by the `documents.scan` job inside the document's tenant. It reads
// the stored bytes once and decides: the size the uploader declared, the kind of file the first bytes say it is, then
// the virus scanner. Clean → `clean`; anything else → `quarantined` with the reason, never downloadable. A scan that
// cannot be done (the store or the scanner failing) is retried by the queue, and quarantines the file once the
// retries run out (PRD §12: "failed scans quarantine the file").
import { createHash } from "node:crypto";
import { DOCUMENT_MAX_BYTES, isDocumentContentType } from "@hrms/shared";
import { SYSTEM_ACTOR, writeAudit } from "../../lib/audit.js";
import { matchesDeclaredType } from "../../lib/storage/file-signature.js";
import { getStorageProvider, StorageObjectTooLargeError } from "../../lib/storage/storage-provider.js";
import { getVirusScanner } from "../../lib/storage/virus-scanner.js";
import { getTenantContext, tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";

export type ScanVerdict = { status: "clean"; sha256: string } | { status: "quarantined"; reason: string; sha256: string | null };

/** The verdict on the bytes alone — pure apart from the scanner, so it is tested without a store. */
export const judgeDocument = async (
  bytes: Buffer,
  declared: { contentType: string; sizeBytes: number },
  scan: (bytes: Buffer) => ReturnType<ReturnType<typeof getVirusScanner>["scan"]>,
): Promise<ScanVerdict> => {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (bytes.length !== declared.sizeBytes) return { status: "quarantined", reason: "The stored file is not the size that was uploaded", sha256 };
  if (!isDocumentContentType(declared.contentType) || !matchesDeclaredType(bytes, declared.contentType)) {
    return { status: "quarantined", reason: "The file's contents don't match its type", sha256 };
  }
  const result = await scan(bytes);
  if (!result.clean) return { status: "quarantined", reason: `Virus found: ${result.threat}`, sha256 };
  return { status: "clean", sha256 };
};

export const scanDocument = async (documentId: string, attempt: { attempt: number; maxAttempts: number }): Promise<ScanVerdict | null> => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("A document scan must run inside its tenant's context");

  const row = await tenantPrisma.document.findUnique({ where: { id: documentId } });
  // Already decided (a rerun), removed meanwhile, or never confirmed: nothing to do.
  if (!row || row.status !== "pending_scan") return null;

  let verdict: ScanVerdict;
  try {
    const bytes = await getStorageProvider().read(row.storageKey, DOCUMENT_MAX_BYTES);
    verdict = await judgeDocument(bytes, row, (data) => getVirusScanner().scan(data));
  } catch (err) {
    if (err instanceof StorageObjectTooLargeError) {
      verdict = { status: "quarantined", reason: "The stored file is larger than allowed", sha256: null };
    } else if (attempt.attempt < attempt.maxAttempts) {
      throw err;
    } else {
      verdict = { status: "quarantined", reason: "The file could not be scanned", sha256: null };
    }
  }

  await tenantTransaction(async (tx) => {
    const moved = await tx.document.updateMany({
      where: { id: documentId, status: "pending_scan" },
      data: {
        status: verdict.status,
        sha256: verdict.sha256,
        scannedAt: new Date(),
        quarantineReason: verdict.status === "quarantined" ? verdict.reason : null,
      },
    });
    if (moved.count === 0) return;
    await writeAudit(tx, {
      tenantId,
      actorUserId: SYSTEM_ACTOR,
      action: "document.scan",
      recordType: "Document",
      recordId: documentId,
      diff: {
        status: { from: "pending_scan", to: verdict.status },
        ...(verdict.status === "quarantined" ? { quarantineReason: { from: null, to: verdict.reason } } : {}),
      },
    });
  });
  return verdict;
};

// Spec 42 (Phase 1 retention): the staging purge against real PostgreSQL. Covers the windows per status, the protected
// states, what is kept (counts, status, failure summary, committed employees), the audit row, idempotency and tenant
// isolation. The purge runs inside a tenant's context exactly as the job runner sets it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { cleanupCreated, createEmployee, createTenant, createUser, type TestTenant } from "../test-support/factories.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";
import { runWithTenantContext } from "../lib/tenant-scope.js";
import { purgeImportStaging, IMPORT_STAGING_PURGE_ACTION } from "../modules/core-hr/import-retention.js";
import { IMPORT_STAGING_PURGE_JOB_TYPE } from "../modules/core-hr/import-retention-defaults.js";
import { registerJobHandlers } from "../jobs/handlers.js";
import { getJobDefinition } from "../jobs/registry.js";

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY);

type Seed = {
  status: "uploaded" | "validating" | "validated" | "committing" | "committed" | "failed" | "cancelled";
  stateChangedAt: Date;
  committedAt?: Date | null;
  rows?: number;
};

describe("Spec 42 import staging retention", { timeout: 90_000 }, () => {
  let tenant: TestTenant;
  let other: TestTenant;
  let uploaderId: string;
  let otherUploaderId: string;
  let seq = 0;

  const seedBatch = async (target: TestTenant, uploader: string, seed: Seed): Promise<string> => {
    seq += 1;
    const batch = await ownerPrisma.importBatch.create({
      data: {
        tenantId: target.id,
        uploadedBy: uploader,
        kind: "employees",
        status: seed.status,
        fileName: `retention-${seq}.csv`,
        fileHash: `hash-${target.marker}-${seq}`,
        totalRows: seed.rows ?? 2,
        stateChangedAt: seed.stateChangedAt,
        committedAt: seed.committedAt ?? null,
        failureMessage: seed.status === "failed" ? "Validation failed before any row was imported" : null,
        validRows: 1,
        invalidRows: 1,
        skippedRows: seed.status === "committed" ? 1 : 0,
        importedRows: seed.status === "committed" ? 1 : 0,
      },
    });
    for (let rowNumber = 2; rowNumber < 2 + (seed.rows ?? 2); rowNumber += 1) {
      await ownerPrisma.importRow.create({
        data: {
          tenantId: target.id,
          batchId: batch.id,
          rowNumber,
          encryptedData: { ciphertext: `secret-${rowNumber}`, pan: "ABCDE1234F" },
          status: rowNumber === 2 ? "valid" : "invalid",
          errors: rowNumber === 2 ? [] : [{ field: "email", message: "Email is not valid" }],
        },
      });
    }
    return batch.id;
  };

  const stagedCount = async (batchId: string): Promise<number> => {
    const rows = await ownerPrisma.importRow.findMany({ where: { batchId }, select: { encryptedData: true } });
    return rows.filter((row) => row.encryptedData !== null).length;
  };

  const purgeAs = (target: TestTenant) => runWithTenantContext(target.id, () => purgeImportStaging(new Date()));

  beforeAll(async () => {
    tenant = await createTenant();
    other = await createTenant();
    uploaderId = (await createUser(tenant, Role.Hr)).user.id;
    otherUploaderId = (await createUser(other, Role.Hr)).user.id;
  });

  afterAll(async () => {
    await cleanupCreated();
  });

  it("registers the purge job type with its handler", () => {
    registerJobHandlers();
    expect(getJobDefinition(IMPORT_STAGING_PURGE_JOB_TYPE)).toBeDefined();
  });

  it("erases only the due batches and keeps the batch row, counts, status and failure summary", async () => {
    const employee = await createEmployee(tenant, { name: `Retention Keeper ${tenant.marker}` });
    const staleUploaded = await seedBatch(tenant, uploaderId, { status: "uploaded", stateChangedAt: daysAgo(31) });
    const staleValidated = await seedBatch(tenant, uploaderId, { status: "validated", stateChangedAt: daysAgo(45) });
    const staleFailed = await seedBatch(tenant, uploaderId, { status: "failed", stateChangedAt: daysAgo(31) });
    const freshFailed = await seedBatch(tenant, uploaderId, { status: "failed", stateChangedAt: daysAgo(10) });
    const freshValidated = await seedBatch(tenant, uploaderId, { status: "validated", stateChangedAt: daysAgo(5) });
    const staleCommitted = await seedBatch(tenant, uploaderId, { status: "committed", stateChangedAt: daysAgo(20), committedAt: daysAgo(8) });
    const freshCommitted = await seedBatch(tenant, uploaderId, { status: "committed", stateChangedAt: daysAgo(3), committedAt: daysAgo(3) });
    const validating = await seedBatch(tenant, uploaderId, { status: "validating", stateChangedAt: daysAgo(400) });
    const committing = await seedBatch(tenant, uploaderId, { status: "committing", stateChangedAt: daysAgo(400) });
    const cancelled = await seedBatch(tenant, uploaderId, { status: "cancelled", stateChangedAt: daysAgo(400) });

    const result = await purgeAs(tenant);
    // stale uploaded, stale validated, stale failed, stale committed: four batches, two rows each.
    expect(result).toEqual({ batchesPurged: 4, rowsErased: 8 });

    for (const id of [staleUploaded, staleValidated, staleFailed, staleCommitted]) {
      expect(await stagedCount(id)).toBe(0);
    }
    for (const id of [freshFailed, freshValidated, freshCommitted, validating, committing, cancelled]) {
      expect(await stagedCount(id)).toBe(2);
    }

    // The batch row keeps what reconciliation and the uploader need.
    const failed = await ownerPrisma.importBatch.findUniqueOrThrow({ where: { id: staleFailed } });
    expect(failed).toMatchObject({ status: "failed", totalRows: 2, validRows: 1, invalidRows: 1, failureMessage: "Validation failed before any row was imported" });
    const committed = await ownerPrisma.importBatch.findUniqueOrThrow({ where: { id: staleCommitted } });
    expect(committed).toMatchObject({ status: "committed", skippedRows: 1, importedRows: 1 });
    const errorRow = await ownerPrisma.importRow.findFirstOrThrow({ where: { batchId: staleCommitted, rowNumber: 3 } });
    expect(errorRow).toMatchObject({ status: "invalid", errors: [{ field: "email", message: "Email is not valid" }], encryptedData: null });

    // No committed employee is touched.
    expect(await ownerPrisma.employee.count({ where: { id: employee.id, tenantId: tenant.id } })).toBe(1);

    // One non-sensitive audit row per purged batch: counts and status, never a row value.
    const audits = await ownerPrisma.auditLog.findMany({ where: { tenantId: tenant.id, action: IMPORT_STAGING_PURGE_ACTION } });
    expect(audits.map((row) => row.recordId).sort()).toEqual([staleUploaded, staleValidated, staleFailed, staleCommitted].sort());
    for (const row of audits) {
      expect(JSON.stringify(row.diff)).not.toMatch(/secret-|ABCDE1234F|ciphertext/);
    }
  });

  it("is idempotent: a second run erases nothing and writes no further audit row", async () => {
    const before = await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: IMPORT_STAGING_PURGE_ACTION } });
    expect(await purgeAs(tenant)).toEqual({ batchesPurged: 0, rowsErased: 0 });
    expect(await ownerPrisma.auditLog.count({ where: { tenantId: tenant.id, action: IMPORT_STAGING_PURGE_ACTION } })).toBe(before);
  });

  it("never reaches another tenant's staging, even when that staging is due", async () => {
    const otherDue = await seedBatch(other, otherUploaderId, { status: "failed", stateChangedAt: daysAgo(90) });
    const ownDue = await seedBatch(tenant, uploaderId, { status: "uploaded", stateChangedAt: daysAgo(90) });

    expect(await purgeAs(tenant)).toEqual({ batchesPurged: 1, rowsErased: 2 });
    expect(await stagedCount(otherDue)).toBe(2);
    expect(await stagedCount(ownDue)).toBe(0);

    // The other tenant's own run erases its batch, and that run never touches this tenant's audit trail.
    expect(await purgeAs(other)).toEqual({ batchesPurged: 1, rowsErased: 2 });
    expect(await stagedCount(otherDue)).toBe(0);
    const otherAudit = await ownerPrisma.auditLog.findFirst({ where: { action: IMPORT_STAGING_PURGE_ACTION, recordId: otherDue } });
    expect(otherAudit?.tenantId).toBe(other.id);
  });
});

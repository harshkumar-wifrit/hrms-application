import { SYSTEM_ACTOR, writeAudit } from "../../lib/audit.js";
import { getTenantContext, tenantTransaction } from "../../lib/tenant-scope.js";

export const LOCATION_RETENTION_JOB = "attendance.location-retention";
export const locationRetentionSchedule = (tenantId: string, timezone: string) => ({ tenantId, type: LOCATION_RETENTION_JOB, cron: "35 0 * * *", timezone });

/** Delete coordinates only. A retried run finds no rows and produces no duplicate audit count. */
export async function purgePunchLocations(now = new Date()) {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("Location retention requires tenant context");
  return tenantTransaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE`;
    const tenant = await tx.tenant.findUnique({ where: { id: tenantId }, select: { punchLocationRetentionDays: true, punchLocationDryRunAt: true } });
    if (!tenant) return 0;
    const cutoff = new Date(now.getTime() - tenant.punchLocationRetentionDays * 86400000);
    if (!tenant.punchLocationDryRunAt) {
      const due = await tx.punchLocation.count({ where: { createdAt: { lt: cutoff } } });
      await tx.tenant.update({ where: { id: tenantId }, data: { punchLocationDryRunAt: now } });
      await writeAudit(tx, { tenantId, actorUserId: SYSTEM_ACTOR, action: "attendance.location-retention.dry-run", recordType: "Tenant", recordId: tenantId,
        reason: "First retention scan; no coordinates deleted", diff: { eligibleCount: { from: 0, to: due } } });
      return 0;
    }
    const removed = await tx.punchLocation.deleteMany({ where: { createdAt: { lt: cutoff } } });
    if (removed.count) await writeAudit(tx, { tenantId, actorUserId: SYSTEM_ACTOR, action: "attendance.location-retention", recordType: "Tenant", recordId: tenantId,
      reason: "Expired punch coordinates", diff: { deletedCount: { from: 0, to: removed.count }, retentionDays: { from: tenant.punchLocationRetentionDays, to: tenant.punchLocationRetentionDays } } });
    return removed.count;
  });
}

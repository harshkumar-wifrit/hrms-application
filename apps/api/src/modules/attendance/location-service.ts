import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AppError } from "../../lib/errors.js";
import { writeAudit } from "../../lib/audit.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { policyScopeFor } from "../employee-groups/service.js";
import { attendanceRulesFor } from "./attendance-policy.js";
import { evaluateGeofence } from "./geofence.js";

export const locationReadingSchema = z.strictObject({
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  accuracyMeters: z.number().finite().min(0).max(100000),
});
export type LocationReading = z.infer<typeof locationReadingSchema>;
const tenantId = () => {
  const id = getTenantContext()?.tenantId;
  if (!id) throw new Error("Location service requires tenant context");
  return id;
};

/** The only location gate. Never persist an unsolicited reading when either switch is off or notice is unacknowledged. */
export async function locationEligibility(employeeId: string, date: string, db: TenantTransactionClient | typeof tenantPrisma = tenantPrisma) {
  const tenant = await db.tenant.findUnique({ where: { id: tenantId() }, select: {
    locationCaptureEnabled: true, locationNoticeVersion: true, locationNoticeText: true, punchLocationRetentionDays: true,
  } });
  const rules = await attendanceRulesFor(employeeId, date, db);
  if (!tenant?.locationCaptureEnabled || rules.config.geofenceMode !== "flag" || !tenant.locationNoticeText || tenant.locationNoticeVersion < 1) {
    return { eligible: false, needsAcknowledgement: false, notice: null, retentionDays: null };
  }
  const placement = await policyScopeFor(employeeId, date, db);
  const branch = placement.branchId ? await db.branch.findUnique({ where: { id: placement.branchId },
    select: { latitude: true, longitude: true, geofenceRadiusMeters: true } }) : null;
  if (!branch || branch.latitude === null || branch.longitude === null || branch.geofenceRadiusMeters === null)
    return { eligible: false, needsAcknowledgement: false, notice: null, retentionDays: null };
  const acknowledgement = await db.locationAcknowledgement.findUnique({ where: {
    tenantId_employeeId_noticeVersion: { tenantId: tenantId(), employeeId, noticeVersion: tenant.locationNoticeVersion },
  } });
  return {
    eligible: true, needsAcknowledgement: !acknowledgement,
    notice: acknowledgement ? null : { version: tenant.locationNoticeVersion, text: tenant.locationNoticeText },
    retentionDays: tenant.punchLocationRetentionDays,
  };
}

export async function acknowledgeLocationNotice(employeeId: string, version: number) {
  return tenantTransaction(async (tx) => {
    const tenant = await tx.tenant.findUnique({ where: { id: tenantId() }, select: { locationNoticeVersion: true, locationNoticeText: true } });
    if (!tenant?.locationNoticeText || tenant.locationNoticeVersion !== version || version < 1) throw new AppError(409, "CONFLICT", "The location notice changed. Read the current notice first.");
    await tx.locationAcknowledgement.upsert({ where: { tenantId_employeeId_noticeVersion: { tenantId: tenantId(), employeeId, noticeVersion: version } },
      create: { id: randomUUID(), tenantId: tenantId(), employeeId, noticeVersion: version }, update: {} });
    return { acknowledged: true, version };
  });
}

export async function evaluatePunchLocation(tx: TenantTransactionClient, employeeId: string, date: string, reading: LocationReading | null | undefined) {
  await tx.$queryRaw`SELECT "id" FROM "Tenant" WHERE "id" = ${tenantId()} FOR SHARE`;
  const eligibility = await locationEligibility(employeeId, date, tx);
  if (!eligibility.eligible || eligibility.needsAcknowledgement) return null;
  const placement = await policyScopeFor(employeeId, date, tx);
  const branch = placement.branchId ? await tx.branch.findUnique({ where: { id: placement.branchId }, select: {
    latitude: true, longitude: true, geofenceRadiusMeters: true, maxAccuracyMeters: true,
  } }) : null;
  if (!branch || branch.latitude === null || branch.longitude === null || branch.geofenceRadiusMeters === null) return null;
  try {
    return evaluateGeofence({ latitude: branch.latitude, longitude: branch.longitude,
      geofenceRadiusMeters: branch.geofenceRadiusMeters, maxAccuracyMeters: branch.maxAccuracyMeters }, reading ?? null);
  } catch {
    // A broken branch fence is a configuration issue, never a reason to reject an otherwise valid punch.
    return null;
  }
}

export const locationSettingsSchema = z.strictObject({
  locationCaptureEnabled: z.boolean(),
  punchLocationRetentionDays: z.number().int().min(1).max(3650),
  missingPunchNoticeAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  reason: z.string().trim().max(2000).optional(),
});
export async function getLocationSettings() {
  return tenantPrisma.tenant.findUnique({ where: { id: tenantId() }, select: {
    locationCaptureEnabled: true, punchLocationRetentionDays: true, missingPunchNoticeAt: true,
    locationNoticeVersion: true, locationNoticeText: true,
  } });
}
export async function updateLocationSettings(input: z.infer<typeof locationSettingsSchema>, actorUserId: string) {
  return tenantTransaction(async (tx) => {
    const current = await tx.tenant.findUnique({ where: { id: tenantId() } });
    if (!current) throw new AppError(404, "NOT_FOUND", "Company not found");
    if (!current.locationCaptureEnabled && input.locationCaptureEnabled) {
      if (!input.reason?.trim()) throw new AppError(400, "VALIDATION_ERROR", "Confirm the customer's legal review with a reason");
      if (!current.locationNoticeText || current.locationNoticeVersion < 1) throw new AppError(409, "CONFLICT", "Publish a location privacy notice before enabling capture");
    }
    const changed = current.locationCaptureEnabled !== input.locationCaptureEnabled || current.punchLocationRetentionDays !== input.punchLocationRetentionDays || current.missingPunchNoticeAt !== input.missingPunchNoticeAt;
    if (!changed) return { locationCaptureEnabled: current.locationCaptureEnabled,
      punchLocationRetentionDays: current.punchLocationRetentionDays, missingPunchNoticeAt: current.missingPunchNoticeAt,
      locationNoticeVersion: current.locationNoticeVersion, locationNoticeText: current.locationNoticeText };
    const updated = await tx.tenant.update({ where: { id: tenantId() }, data: {
      locationCaptureEnabled: input.locationCaptureEnabled,
      punchLocationRetentionDays: input.punchLocationRetentionDays,
      missingPunchNoticeAt: input.missingPunchNoticeAt,
    }, select: { locationCaptureEnabled: true, punchLocationRetentionDays: true, missingPunchNoticeAt: true, locationNoticeVersion: true, locationNoticeText: true } });
    if (current.missingPunchNoticeAt !== input.missingPunchNoticeAt) {
      const [hour, minute] = input.missingPunchNoticeAt.split(":").map(Number);
      await tx.jobSchedule.updateMany({ where: { tenantId: tenantId(), type: "attendance.missing-punch-notice" },
        data: { cron: `${minute} ${hour} * * *` } });
    }
    await writeAudit(tx, { tenantId: tenantId(), actorUserId, action: "attendance.location-settings.update", recordType: "Tenant", recordId: tenantId(),
      reason: input.reason ?? "Attendance setting change", diff: {
        locationCaptureEnabled: { from: current.locationCaptureEnabled, to: input.locationCaptureEnabled },
        punchLocationRetentionDays: { from: current.punchLocationRetentionDays, to: input.punchLocationRetentionDays },
        missingPunchNoticeAt: { from: current.missingPunchNoticeAt, to: input.missingPunchNoticeAt },
      } });
    return updated;
  });
}
export const noticeSchema = z.strictObject({ text: z.string().trim().min(100).max(10000), reason: z.string().trim().min(1).max(2000) });
export async function publishLocationNotice(input: z.infer<typeof noticeSchema>, actorUserId: string) {
  return tenantTransaction(async (tx) => {
    const current = await tx.tenant.findUnique({ where: { id: tenantId() }, select: { locationNoticeVersion: true, locationNoticeText: true } });
    if (!current) throw new AppError(404, "NOT_FOUND", "Company not found");
    const updated = await tx.tenant.update({ where: { id: tenantId() }, data: {
      locationNoticeVersion: { increment: 1 }, locationNoticeText: input.text,
    }, select: { locationNoticeVersion: true, locationNoticeText: true } });
    await writeAudit(tx, { tenantId: tenantId(), actorUserId, action: "attendance.location-notice.publish", recordType: "Tenant", recordId: tenantId(),
      reason: input.reason, diff: { locationNoticeVersion: { from: current.locationNoticeVersion, to: updated.locationNoticeVersion },
        locationNoticeText: { from: current.locationNoticeText ? "[previous version]" : null, to: "[new version]" } } });
    return updated;
  });
}

import { z } from "zod";
import { todayInTimeZone } from "../../lib/dates.js";
import { getTenantContext, tenantPrisma } from "../../lib/tenant-scope.js";
import { addIsoDays } from "../shifts/zoned-time.js";
import { processDays, type ProcessReason } from "./process-days.js";

export const ATTENDANCE_PROCESS_JOB = "attendance.process";
export const attendanceProcessPayload = z.strictObject({ from: z.iso.date().optional(), to: z.iso.date().optional(), employeeIds: z.array(z.string()).max(1000).optional(), actorUserId: z.string().optional(),
  reason: z.enum(["nightly", "reprocess", "regularization", "leave", "policy_change", "roster_change", "holiday_change", "mapping", "unpin"]).optional() });
export const attendanceProcessSchedule = (tenantId: string, timezone: string) => ({ tenantId, type: ATTENDANCE_PROCESS_JOB, cron: "0 2 * * *", timezone });

// The processing window that `processDays` accepts (the on-demand route enforces the same 62 days).
const PROCESS_WINDOW_DAYS = 62;

/**
 * Processes a changed range of any length (a roster or holiday change can span a year) as consecutive windows, each its own
 * bounded run. Used only by the change hooks; `POST /api/attendance/process` still refuses a range over 62 days.
 */
export async function runAttendanceProcessWindowed(payload: { from: string; to: string; employeeIds?: string[]; reason: NonNullable<z.infer<typeof attendanceProcessPayload>["reason"]> }) {
  for (let start = payload.from; start <= payload.to; start = addIsoDays(start, PROCESS_WINDOW_DAYS)) {
    const windowEnd = addIsoDays(start, PROCESS_WINDOW_DAYS - 1);
    await runAttendanceProcess({ from: start, to: windowEnd < payload.to ? windowEnd : payload.to, employeeIds: payload.employeeIds, reason: payload.reason });
  }
}

export async function runAttendanceProcess(payload: z.infer<typeof attendanceProcessPayload>) {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("Attendance processor requires tenant context");
  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  const today = todayInTimeZone(tenant?.timezone ?? "UTC");
  return processDays(payload.from ?? addIsoDays(today, -2), payload.to ?? addIsoDays(today, -1), payload.employeeIds,
    (payload.reason ?? (payload.from ? "reprocess" : "nightly")) as ProcessReason, payload.actorUserId);
}

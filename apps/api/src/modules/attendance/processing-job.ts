import { z } from "zod";
import { todayInTimeZone } from "../../lib/dates.js";
import { getTenantContext, tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { addIsoDays } from "../shifts/zoned-time.js";
import { enqueue } from "../../jobs/enqueue.js";
import { catchUpAttendance, processDays, type CatchUpLimits, type ProcessReason } from "./process-days.js";

export const ATTENDANCE_PROCESS_JOB = "attendance.process";
export const attendanceProcessPayload = z.strictObject({ from: z.iso.date().optional(), to: z.iso.date().optional(), employeeIds: z.array(z.string()).max(1000).optional(), actorUserId: z.string().optional(),
  reason: z.enum(["nightly", "reprocess", "regularization", "leave", "policy_change", "roster_change", "holiday_change", "mapping", "unpin"]).optional(),
  // A continuation of a catch-up chain: resume the history at this date. `catchUpChain` names the run that started the chain
  // (its minute, UTC), so each chain's continuations have their own idempotency keys and a later chain is never deduplicated away.
  catchUpCursor: z.iso.date().optional(), catchUpChain: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/).optional() });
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

/**
 * The nightly run (no range) processes yesterday and the day before, then catches up the history that no run has reached
 * (a missed run, a blocked day, a schedule added later), a bounded slice at a time. A continuation (`catchUpCursor`) resumes
 * the catch-up only. A run with a range processes only that range.
 */
export async function runAttendanceProcess(payload: z.infer<typeof attendanceProcessPayload>, limits?: CatchUpLimits) {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("Attendance processor requires tenant context");
  const now = new Date();
  if (payload.catchUpCursor) return { catchUp: await runCatchUp(now, payload.catchUpCursor, payload.catchUpChain, payload.actorUserId, limits) };
  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  const today = todayInTimeZone(tenant?.timezone ?? "UTC");
  const window = await processDays(payload.from ?? addIsoDays(today, -2), payload.to ?? addIsoDays(today, -1), payload.employeeIds,
    (payload.reason ?? (payload.from ? "reprocess" : "nightly")) as ProcessReason, payload.actorUserId);
  if (payload.from || payload.employeeIds) return { window };
  return { window, catchUp: await runCatchUp(now, undefined, undefined, payload.actorUserId, limits) };
}

/** One bounded catch-up slice. If it stopped early, the continuation is queued at the cursor it stopped on. */
async function runCatchUp(now: Date, cursor: string | undefined, chain: string | undefined, actorUserId: string | undefined, limits?: CatchUpLimits) {
  const runChain = chain ?? now.toISOString().slice(0, 16);
  const catchUp = await catchUpAttendance(now, actorUserId, cursor, limits);
  if (catchUp.nextCursor) {
    const tenantId = getTenantContext()?.tenantId ?? null;
    // A duplicate delivery of this same slice queues the same continuation key, so it is not queued twice.
    await tenantTransaction((tx) => enqueue(tx, { type: ATTENDANCE_PROCESS_JOB, tenantId, runAt: new Date(),
      payload: { catchUpCursor: catchUp.nextCursor, catchUpChain: runChain, actorUserId },
      idempotencyKey: `${ATTENDANCE_PROCESS_JOB}:catch-up:${runChain}:${catchUp.nextCursor}` }));
  }
  return catchUp;
}

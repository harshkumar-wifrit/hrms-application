import { randomUUID } from "node:crypto";
import { todayInTimeZone } from "../../lib/dates.js";
import { notify } from "../../lib/notify/notify.js";
import { getTenantContext, tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { addIsoDays } from "../shifts/zoned-time.js";
import { shortHoursWhere } from "./short-hours.js";

export const MISSING_PUNCH_NOTICE_JOB = "attendance.missing-punch-notice";
export const missingPunchNoticeSchedule = (tenantId: string, timezone: string) => ({ tenantId, type: MISSING_PUNCH_NOTICE_JOB, cron: "0 10 * * *", timezone });
export async function sendMissingPunchNotices(now = new Date()) {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("Missing punch scan requires tenant context");
  const tenant = await tenantPrisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
  const yesterday = addIsoDays(todayInTimeZone(tenant.timezone, now), -1);
  // Spec 53 / NT-07: yesterday's days with a missing punch, short hours, or an absence without leave. A day HR already
  // corrected (pinned) has nothing left for the employee to regularize.
  const rows = await tenantPrisma.attendanceDay.findMany({ where: { date: new Date(`${yesterday}T00:00:00Z`), isCorrected: false,
    OR: [{ status: "missing_punch" }, shortHoursWhere, { status: "absent", leaveFraction: 0 }] },
    select: { employeeId: true, employee: { select: { user: { select: { id: true } } } } } });
  let sent = 0;
  for (const row of rows) {
    const userId = row.employee.user?.id;
    if (!userId) continue;
    const created = await tenantTransaction(async (tx) => {
      const claim = await tx.attendanceNoticeClaim.createMany({ data: [{ id: randomUUID(), tenantId, employeeId: row.employeeId,
        date: new Date(`${yesterday}T00:00:00Z`), type: "NT-07" }], skipDuplicates: true });
      if (claim.count === 0) return false;
      await notify(tx, { tenantId, type: "NT-07", recipients: [userId], data: { attendanceDate: yesterday },
        link: "/ess/attendance" });
      return true;
    });
    if (created) sent += 1;
  }
  return { sent };
}

import { randomUUID } from "node:crypto";
import { loadAccess } from "../../lib/access/access.js";
import { resolvedGrant } from "../../lib/access/rbac.js";
import { todayInTimeZone } from "../../lib/dates.js";
import { notify, resolveUsersWithPermission } from "../../lib/notify/notify.js";
import { getTenantContext, tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { addIsoDays } from "../shifts/zoned-time.js";
import { attendancePeriodFor } from "./attendance-policy.js";
import { canReachHistoricalAttendance, historicalScopeResolver } from "./historical-access.js";
import { attendanceDateForPunch } from "./punch-date.js";

export const ATTENDANCE_LOCK_REMINDER_JOB = "attendance.lock-reminders";
export const attendanceLockReminderSchedule = (tenantId: string, timezone: string) => ({ tenantId, type: ATTENDANCE_LOCK_REMINDER_JOB, cron: "15 9 * * *", timezone });

export async function sendAttendanceLockReminders(now = new Date()) {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("Lock reminders require tenant context");
  const tenant = await tenantPrisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
  const today = todayInTimeZone(tenant.timezone, now);
  const entities = await tenantPrisma.legalEntity.findMany({ select: { id: true } });
  let sent = 0;
  for (const entity of entities) {
    const periods = new Map<string, Awaited<ReturnType<typeof attendancePeriodFor>>>();
    for (let offset = 0; offset <= 120; offset += 15) {
      try {
        const period = await attendancePeriodFor(addIsoDays(today, -offset), entity.id);
        periods.set(`${period.start}:${period.end}`, period);
      } catch { /* No published period on this historical date. */ }
    }
    for (const period of periods.values()) {
      const daysLeft = Math.round((Date.parse(`${period.plannedLockDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
      if (daysLeft !== 3 && daysLeft !== 1) continue;
      const activeLock = await tenantPrisma.periodLock.findFirst({ where: { kind: "attendance", legalEntityId: entity.id,
        periodStart: new Date(`${period.start}T00:00:00Z`), periodEnd: new Date(`${period.end}T00:00:00Z`), reopenedAt: null }, select: { id: true } });
      if (activeLock) continue;
      const [punches, requests] = await Promise.all([
        tenantPrisma.punchLog.findMany({ where: {
          punchedAt: { gte: new Date(`${period.start}T00:00:00Z`), lt: new Date(Date.parse(`${period.end}T00:00:00Z`) + 2 * 86400000) },
          reviewFlags: { hasSome: ["out_of_fence", "location_unavailable", "location_imprecise", "offline_sync", "clock_drift", "auto_clock_out"] } },
          select: { employeeId: true, punchedAt: true, clientMeta: true, reviews: { take: 1, select: { id: true } } } }),
        tenantPrisma.attendanceRegularization.findMany({ where: { status: { in: ["pending", "sent_back"] },
          date: { gte: new Date(`${period.start}T00:00:00Z`), lte: new Date(`${period.end}T00:00:00Z`) } }, select: { employeeId: true, date: true } }),
      ]);
      const scopeFor = await historicalScopeResolver();
      const punchItems = await Promise.all(punches.filter((punch) => punch.employeeId && punch.reviews.length === 0).map(async (punch) => ({
        employeeId: punch.employeeId!, date: await attendanceDateForPunch(punch.employeeId!, punch.punchedAt, tenant.timezone, undefined, punch.clientMeta) })));
      const openItems = [
        ...punchItems,
        ...requests.map((request) => ({ employeeId: request.employeeId, date: request.date.toISOString().slice(0, 10) })),
      ].filter((item) => item.date >= period.start && item.date <= period.end && scopeFor(item.employeeId, item.date)?.entityId === entity.id);
      if (!openItems.length) continue;
      const candidateIds = await tenantTransaction((tx) => resolveUsersWithPermission(tx, "attendance:approve"));
      for (const userId of candidateIds) {
        const count = await tenantTransaction(async (tx) => {
          const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, employeeId: true } });
          if (!user?.employeeId) return 0;
          const access = await loadAccess(tx, user);
          const grant = resolvedGrant(access, "attendance:approve");
          if (grant.scope !== "team" && grant.scope !== "department") return 0;
          let total = 0;
          for (const item of openItems) if (await canReachHistoricalAttendance(access, "attendance:approve", item.employeeId, item.date, tx, scopeFor)) total += 1;
          return total;
        });
        if (!count) continue;
        const created = await tenantTransaction(async (tx) => {
          const user = await tx.user.findUnique({ where: { id: userId }, select: { employeeId: true } });
          if (!user?.employeeId) return false;
          const claim = await tx.attendanceNoticeClaim.createMany({ data: [{ id: randomUUID(), tenantId, employeeId: user.employeeId,
            date: new Date(`${period.end}T00:00:00Z`), type: `NT-09-${daysLeft}` }], skipDuplicates: true });
          if (!claim.count) return false;
          await notify(tx, { tenantId, type: "NT-09", recipients: [userId], data: { periodEnd: period.end, daysLeft, openCount: count },
            link: "/attendance/review" });
          return true;
        });
        if (created) sent += 1;
      }
    }
  }
  return { sent };
}

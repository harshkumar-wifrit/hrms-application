import type { Access } from "../../lib/access/rbac.js";
import { todayInTimeZone } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { getTenantContext, tenantPrisma } from "../../lib/tenant-scope.js";
import { canReachHistoricalAttendance, historicalScopeResolver } from "./historical-access.js";
import { liveReadingFor } from "./punch-service.js";
import { addIsoDays, zonedInstant } from "../shifts/zoned-time.js";

type LivePunch = { kind: string; punchedAt: string };

/** Worked and break minutes so far, from the workday's punches (an open "in" counts up to now). Same rule as the employee card. */
export const elapsedMinutes = (punches: readonly LivePunch[], now: Date) => {
  let workStart: number | null = null; let breakStart: number | null = null; let work = 0; let breaks = 0;
  for (const punch of punches) {
    const at = Date.parse(punch.punchedAt);
    if (punch.kind === "in" && workStart === null) workStart = at;
    if (punch.kind === "break_start" && workStart !== null) { work += Math.max(0, at - workStart); workStart = null; breakStart = at; }
    if (punch.kind === "break_end" && breakStart !== null) { breaks += Math.max(0, at - breakStart); breakStart = null; workStart = at; }
    if (punch.kind === "out") {
      if (workStart !== null) work += Math.max(0, at - workStart);
      if (breakStart !== null) breaks += Math.max(0, at - breakStart);
      workStart = null; breakStart = null;
    }
  }
  if (workStart !== null) work += Math.max(0, now.getTime() - workStart);
  if (breakStart !== null) breaks += Math.max(0, now.getTime() - breakStart);
  return { workMinutes: Math.floor(work / 60_000), breakMinutes: Math.floor(breaks / 60_000) };
};

const READ_CONCURRENCY = 8;

/**
 * Today's attendance as it stands, for managers, HR and administrators within their `attendance:read` reach (as of today's
 * placement, the register's rule). Each employee gets the SAME provisional reading they see on My Attendance — their
 * workday (a night shift that began yesterday stays on yesterday), shift, attendance policy, the Spec 50 evaluation and the
 * live state — so there is one attendance engine and no second interpretation. Nothing is written: `AttendanceDay` stays
 * the processed record, and every item is marked provisional. Rows are paged (`LIVE_PAGE_SIZE`); the summary covers everyone. An employee whose configuration is missing is listed with
 * that reason instead of a fabricated status, and never stops the others.
 */
export const LIVE_PAGE_SIZE = 50;

export async function liveAttendance(access: Access, now = new Date(), page = 1) {
  const tenantId = getTenantContext()?.tenantId ?? "";
  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true, legacyOwnerEmployeeId: true } });
  const timezone = tenant?.timezone ?? "UTC";
  const date = todayInTimeZone(timezone, now);

  const [employees, scopeFor] = await Promise.all([
    tenantPrisma.employee.findMany({ where: { status: "active", ...(tenant?.legacyOwnerEmployeeId ? { id: { not: tenant.legacyOwnerEmployeeId } } : {}) },
      select: { id: true, name: true, code: true }, orderBy: { name: "asc" } }),
    historicalScopeResolver(),
  ]);
  const reachable: typeof employees = [];
  for (const employee of employees) {
    if (await canReachHistoricalAttendance(access, "attendance:read", employee.id, date, tenantPrisma, scopeFor)) reachable.push(employee);
  }

  const readOne = async (employee: (typeof reachable)[number]) => {
    const base = { employeeId: employee.id, employeeName: employee.name, employeeCode: employee.code, provisional: true as const };
    try {
      const view = await liveReadingFor(employee.id, now);
      const ins = view.punches.filter((punch) => punch.kind === "in" || punch.kind === "unknown");
      const outs = view.punches.filter((punch) => punch.kind === "out");
      const elapsed = elapsedMinutes(view.punches, now);
      return { ...base, date: view.date, zone: view.zone, configured: true as const,
        shift: view.shift, policy: view.policy,
        clockInAt: ins[0]?.punchedAt ?? null, clockOutAt: outs.at(-1)?.punchedAt ?? null, punchCount: view.punches.length,
        activity: view.live.activity, activityLabel: view.live.activityLabel, stateLabel: view.live.stateLabel,
        explanation: view.live.explanation, attention: view.live.attention,
        lateMinutes: view.result.lateMinutes, workMinutes: elapsed.workMinutes, breakMinutes: elapsed.breakMinutes,
        flags: view.result.flags, reviewFlags: [...new Set(view.punches.flatMap((punch) => punch.reviewFlags))],
        needsReview: view.live.review.required };
    } catch (error) {
      if (!(error instanceof AppError) || error.status >= 500) throw error;
      return { ...base, date, zone: timezone, configured: false as const, shift: null, policy: null, clockInAt: null, clockOutAt: null,
        punchCount: 0, activity: "not_clocked_in" as const, activityLabel: "Not configured", stateLabel: "Not configured",
        explanation: error.message, attention: false, lateMinutes: 0, workMinutes: 0, breakMinutes: 0, flags: [] as string[], reviewFlags: [] as string[], needsReview: false };
    }
  };
  // The full reading is per employee (about one schedule, policy and evaluation each), so it is paged; the headline
  // counts cover everyone in reach and come from one query over today's raw punches (last punch of the calendar day).
  const pageEmployees = reachable.slice((page - 1) * LIVE_PAGE_SIZE, page * LIVE_PAGE_SIZE);
  const items: Awaited<ReturnType<typeof readOne>>[] = [];
  for (let start = 0; start < pageEmployees.length; start += READ_CONCURRENCY) {
    items.push(...await Promise.all(pageEmployees.slice(start, start + READ_CONCURRENCY).map(readOne)));
  }
  const dayStart = zonedInstant(date, "00:00", timezone);
  const dayEnd = zonedInstant(addIsoDays(date, 1), "00:00", timezone);
  const punches = await tenantPrisma.punchLog.findMany({ where: { employeeId: { in: reachable.map((employee) => employee.id) }, punchedAt: { gte: dayStart, lt: dayEnd } },
    select: { employeeId: true, direction: true }, orderBy: { punchedAt: "asc" } });
  const last = new Map<string, string>();
  for (const punch of punches) if (punch.employeeId) last.set(punch.employeeId, punch.direction);
  const lastDirections = [...last.values()];
  return {
    provisional: true as const, date, timezone, generatedAt: now.toISOString(), items,
    total: reachable.length, page, pageSize: LIVE_PAGE_SIZE,
    summary: {
      employees: reachable.length,
      clockedIn: lastDirections.filter((direction) => direction === "in" || direction === "break_end" || direction === "unknown").length,
      onBreak: lastDirections.filter((direction) => direction === "break_start").length,
      clockedOut: lastDirections.filter((direction) => direction === "out").length,
      notClockedIn: reachable.length - lastDirections.length,
    },
  };
}

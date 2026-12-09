import { todayInTimeZone } from "../../lib/dates.js";
import { tenantPrisma, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { scheduleFor } from "../shifts/schedule-loader.js";
import { addIsoDays } from "../shifts/zoned-time.js";

/** Attribute a punch near midnight to the attendance date whose shift window contains it. */
export async function attendanceDateForPunch(employeeId: string, punchedAt: Date, tenantZone: string,
  db: TenantTransactionClient | typeof tenantPrisma = tenantPrisma): Promise<string> {
  const localDate = todayInTimeZone(tenantZone, punchedAt);
  const candidates = [addIsoDays(localDate, -1), localDate, addIsoDays(localDate, 1)];
  let closest: { date: string; distance: number } | null = null;
  for (const date of candidates) {
    const schedule = await scheduleFor(employeeId, date, db);
    if (!schedule.startAt || !schedule.endAt) continue;
    const start = Date.parse(schedule.startAt), end = Date.parse(schedule.endAt);
    const at = punchedAt.getTime();
    if (at < start - 4 * 3600000 || at > end + 6 * 3600000) continue;
    const distance = Math.abs(at - start);
    if (!closest || distance < closest.distance) closest = { date, distance };
  }
  return closest?.date ?? localDate;
}

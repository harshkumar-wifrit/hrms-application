import { tenantPrisma, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { attendanceDateOf } from "./attendance-window.js";

/**
 * The attendance workday of a saved punch: the one it recorded when it was accepted (`clientMeta.attendanceDate`), else the
 * workday whose window holds it (nearest shift start when windows overlap), else its local date. The window is the one the
 * punch route, My Attendance and the processing use (`attendance-window.ts`). `tenantZone` is kept for existing callers; the
 * zone of each candidate workday comes from its schedule.
 */
export async function attendanceDateForPunch(employeeId: string, punchedAt: Date, tenantZone: string,
  db: TenantTransactionClient | typeof tenantPrisma = tenantPrisma, clientMeta?: unknown): Promise<string> {
  void tenantZone;
  return attendanceDateOf(employeeId, punchedAt, clientMeta, db);
}

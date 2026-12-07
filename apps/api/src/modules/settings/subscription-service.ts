import { ModuleCode, type SubscriptionModule, type SubscriptionResponse } from "@hrms/shared";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { workforceWhere } from "../../lib/access/ownership.js";
import { toModuleDetail } from "../tenants/service.js";

const MODULE_ORDER: ModuleCode[] = [ModuleCode.CoreHr, ModuleCode.Attendance, ModuleCode.Ess, ModuleCode.Reports];

/**
 * The tenant's own subscriptions, read-only. Status and seats are derived exactly as the platform
 * console does (`toModuleDetail`, spec 10), so the two screens can't disagree — but only the fields a
 * tenant should see are copied out: no plan, price or billing basis (billing is off-platform in
 * Increment 1). Seats follow spec 10's rule: Employee Self-Service counts active users, every other
 * module counts active employees.
 */
export const getSubscription = async (tenantId: string): Promise<SubscriptionResponse> => {
  const [rows, employees, activeUsers] = await Promise.all([
    tenantPrisma.tenantModule.findMany({ where: { tenantId }, include: { module: true } }),
    // Decision OWN-1: the owner's legacy employee record (older tenants) takes no seat.
    tenantPrisma.employee.count({ where: { ...(await workforceWhere(tenantPrisma)), status: "active" } }),
    tenantPrisma.user.count({ where: { status: "active" } }),
  ]);

  const now = new Date();
  const modules: SubscriptionModule[] = rows
    .map((row) => toModuleDetail({ ...row, moduleCode: row.moduleCode as ModuleCode }, row.moduleCode === ModuleCode.Ess ? activeUsers : employees, now))
    .sort((a, b) => MODULE_ORDER.indexOf(a.moduleCode) - MODULE_ORDER.indexOf(b.moduleCode))
    .map((detail) => ({
      moduleCode: detail.moduleCode,
      moduleName: detail.moduleName,
      effectiveStatus: detail.effectiveStatus,
      graceDaysLeft: detail.graceDaysLeft,
      endsAt: detail.endsAt,
      seatLimit: detail.seatLimit,
      seatsUsed: detail.seatsUsed,
    }));

  return { modules };
};

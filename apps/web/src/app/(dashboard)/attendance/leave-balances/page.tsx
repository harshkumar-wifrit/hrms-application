import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { LeaveBalanceManagement } from "./leave-balance-management";

export default async function LeaveBalanceManagementRoute({ searchParams }: { searchParams: Promise<{ batch?: string }> }) {
  const { batch } = await searchParams;
  const result = await requireTenantSession("/attendance/leave-balances");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  if (!hasPermission(result.session, "leave:read")) return <ForbiddenState variant="role" />;
  if (!result.session.enabledModules.includes(ModuleCode.Attendance)) return <ModuleLockedState />;
  return <LeaveBalanceManagement canAdjust={hasPermission(result.session, "leave:adjust")} initialBatchId={batch} />;
}

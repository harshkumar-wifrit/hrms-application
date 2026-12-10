import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasAny, hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { EmployeeAttendancePage } from "./employee-attendance-page";

export default async function EmployeeAttendanceRoute() {
  const result = await requireTenantSession("/ess/attendance");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  if (!result.session.enabledModules.includes(ModuleCode.Attendance)) return <ModuleLockedState />;
  if (!result.session.user.employeeId || !hasAny(result.session, ["attendance:read", "attendance:check-in"])) return <ForbiddenState variant="employees-only" />;
  return <EmployeeAttendancePage tenantId={result.session.tenant!.id} employeeId={result.session.user.employeeId} canRegularize={hasPermission(result.session, "attendance:regularize")} />;
}

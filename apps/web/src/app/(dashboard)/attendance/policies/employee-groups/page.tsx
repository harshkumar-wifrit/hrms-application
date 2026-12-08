import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { EmployeeGroupsPage } from "@/app/(dashboard)/settings/policies/employee-groups-page";

// Spec 50: Attendance & Leave → Shifts & Policies → Employee Groups. The same screen as Settings (kept for old links).
export default async function AttendanceEmployeeGroupsRoute() {
  const result = await requireTenantSession("/attendance/policies/employee-groups");
  if (!result.ok) return <div className="py-12"><ForbiddenState variant="platform-admin" /></div>;
  const { session } = result;
  if (!session.enabledModules.includes(ModuleCode.Attendance)) return <div className="py-12"><ModuleLockedState /></div>;
  if (!hasPermission(session, "policy:configure")) return <div className="py-12"><ForbiddenState variant="role" /></div>;
  return <EmployeeGroupsPage timeZone={session.tenant?.timezone ?? "UTC"} />;
}

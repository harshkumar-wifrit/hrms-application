import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { AttendanceSettingsPage } from "./attendance-settings-page";

// Spec 48: Attendance & Leave → Settings. Holidays (`holiday:manage`). Shifts moved to Shifts & policies (spec 49).
// Attendance rules (spec 50) add theirs here when built.
export default async function AttendanceSettingsRoute() {
  const result = await requireTenantSession("/attendance/settings");
  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }
  const canHolidays = hasPermission(result.session, "holiday:manage");
  const canManage = hasPermission(result.session, "settings:manage");
  const canManageLeave = hasPermission(result.session, "leave:policy");
  if (!canHolidays && !canManage && !canManageLeave) {
    return (
      <div className="py-12">
        <ForbiddenState variant="role" />
      </div>
    );
  }
  if (!result.session.enabledModules.includes(ModuleCode.Attendance)) {
    return (
      <div className="py-12">
        <ModuleLockedState />
      </div>
    );
  }
  return <AttendanceSettingsPage canConfigurePolicies={hasPermission(result.session, "policy:configure")} canManageLocation={canManage} canViewHolidays={canHolidays} canManageLeave={canManageLeave} />;
}

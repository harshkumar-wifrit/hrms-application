import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { AttendanceSettingsPage } from "./attendance-settings-page";

// Spec 48: Attendance & Leave → Settings. Holidays is the first tab (`holiday:manage`); shifts and attendance rules
// (specs 49–50) add theirs here when they are built.
export default async function AttendanceSettingsRoute() {
  const result = await requireTenantSession("/attendance/settings");
  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }
  if (!hasPermission(result.session, "holiday:manage")) {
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
  return <AttendanceSettingsPage canConfigurePolicies={hasPermission(result.session, "policy:configure")} />;
}

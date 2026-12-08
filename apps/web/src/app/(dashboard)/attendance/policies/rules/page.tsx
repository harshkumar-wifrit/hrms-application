import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { AttendancePolicyList } from "../attendance-policy-list";

// Spec 50: Attendance & Leave → Shifts & Policies → Attendance Rules. Writing policies needs `policy:configure`, as in Settings.
export default async function AttendanceRulesRoute() {
  const result = await requireTenantSession("/attendance/policies/rules");
  if (!result.ok) return <div className="py-12"><ForbiddenState variant="platform-admin" /></div>;
  const { session } = result;
  if (!session.enabledModules.includes(ModuleCode.Attendance)) return <div className="py-12"><ModuleLockedState /></div>;
  if (!hasPermission(session, "policy:configure")) return <div className="py-12"><ForbiddenState variant="role" /></div>;
  return <AttendancePolicyList type="attendance_rules" timeZone={session.tenant?.timezone ?? "UTC"} />;
}

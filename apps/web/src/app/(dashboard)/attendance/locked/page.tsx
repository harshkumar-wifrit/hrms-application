import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { LockedAttendancePage } from "./locked-attendance-page";

export default async function LockedAttendanceRoute() {
  const result = await requireTenantSession("/attendance/locked");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  if (!result.session.enabledModules.includes(ModuleCode.Attendance)) return <ModuleLockedState />;
  if (!hasPermission(result.session, "attendance:read-locked")) return <ForbiddenState variant="role" />;
  return <LockedAttendancePage />;
}

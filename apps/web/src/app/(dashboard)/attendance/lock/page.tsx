import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { AttendanceLockPage } from "./attendance-lock-page";

export default async function LockRoute() {
  const result = await requireTenantSession("/attendance/lock");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  if (!result.session.enabledModules.includes(ModuleCode.Attendance)) return <ModuleLockedState />;
  if (!hasPermission(result.session, "attendance:lock")) return <ForbiddenState variant="role" />;
  return <AttendanceLockPage />;
}

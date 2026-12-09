import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { MyAttendanceCard } from "@/components/attendance/my-attendance-card";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { AttendanceNotConfigured } from "@/components/attendance/attendance-not-configured";
import { webAttendanceEligibility } from "@/lib/session";

export default async function MyAttendancePage() {
  const result = await requireTenantSession("/attendance/my");
  if (!result.ok) return <div className="py-12"><ForbiddenState variant="platform-admin" /></div>;
  const { session } = result;
  if (!session.enabledModules.includes(ModuleCode.Attendance)) return <div className="py-12"><ModuleLockedState /></div>;
  if (session.user.owner || !session.user.employeeId || !hasPermission(session, "attendance:check-in")) return <div className="py-12"><ForbiddenState variant="employees-only" /></div>;
  const eligibility = await webAttendanceEligibility();
  if (eligibility?.reason === "policy_not_configured") {
    return <div className="mx-auto max-w-3xl space-y-5"><div><h1 className="text-2xl font-semibold">My Attendance</h1></div><AttendanceNotConfigured /></div>;
  }
  if (eligibility?.available !== true) return <div className="py-12"><ForbiddenState variant="role" /></div>;
  return <div className="mx-auto max-w-3xl space-y-5"><div><h1 className="text-2xl font-semibold">My Attendance</h1><p className="text-sm text-muted-foreground">Your attendance activity and provisional status.</p></div><MyAttendanceCard canClockIn={hasPermission(session, "attendance:check-in")} tenantId={session.tenant!.id} employeeId={session.user.employeeId} /></div>;
}

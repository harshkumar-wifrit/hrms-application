import Link from "next/link";
import { Clock3 } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState, ForbiddenState } from "@/components/states";
import { reachesOthers } from "@/lib/access";
import { requireAnySession } from "@/lib/require-session";
import { ModuleCode } from "@hrms/shared";
import { hasPermission } from "@/lib/access";
import { MyAttendanceCard } from "@/components/attendance/my-attendance-card";
import { AttendanceNotConfigured } from "@/components/attendance/attendance-not-configured";
import { webAttendanceEligibility } from "@/lib/session";
import { EssRequestsCard } from "../ess/ess-requests-card";

export default async function EmployeePage() {
  const session = await requireAnySession("/employee");
  // Decision OWN-1: the owner is not an employee (the sidebar hides "My workspace"; this covers a typed URL).
  if (session.user.owner) {
    return (
      <div className="py-12">
        <ForbiddenState variant="employees-only" />
      </div>
    );
  }
  const attendanceOffered = Boolean(session.tenant && session.user.employeeId && session.enabledModules.includes(ModuleCode.Attendance) && hasPermission(session, "attendance:check-in"));
  const eligibility = attendanceOffered ? await webAttendanceEligibility() : null;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">Employee Dashboard</h1>
        <p className="text-sm text-muted-foreground">Welcome to your workspace.</p>
      </div>
      {eligibility?.available && session.tenant && session.user.employeeId
        ? <MyAttendanceCard compact canClockIn={hasPermission(session, "attendance:check-in")} tenantId={session.tenant.id} employeeId={session.user.employeeId} />
        : eligibility?.reason === "policy_not_configured"
          ? <AttendanceNotConfigured />
          : <EmptyState icon={Clock3} title="Your workspace" description="Your available employee services appear here." />}
      <EssRequestsCard />
      {/* Ordinary employees open their profile from the sidebar ("My Profile"); staff, whose sidebar has no such item, keep this link. */}
      {session.user.employeeId && reachesOthers(session) && (
        <div>
          <Link href="/employee/profile" className={buttonVariants({ variant: "outline" })}>
            View my profile
          </Link>
        </div>
      )}
    </div>
  );
}

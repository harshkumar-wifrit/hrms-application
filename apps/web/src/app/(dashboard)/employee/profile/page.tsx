import { notFound } from "next/navigation";
import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission, reachesOthers } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { EmployeeDetailPage } from "../../core-hr/employees/[id]/employee-detail-page";

export default async function EmployeeProfilePage() {
  const result = await requireTenantSession("/employee/profile");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  const { session } = result;
  // Decision OWN-1: the owner is not an employee; their own account is in Personal Settings.
  if (session.user.owner) return <ForbiddenState variant="employees-only" />;
  const employeeId = session.user.employeeId;
  if (!employeeId) notFound();
  if (!session.enabledModules.includes(ModuleCode.CoreHr)) return <ModuleLockedState />;
  return (
    <EmployeeDetailPage
      employeeId={employeeId}
      canBrowseDirectory={reachesOthers(session, "employee:read")}
      canSeeDocuments={hasPermission(session, "document:view")}
      timeZone={session.tenant?.timezone ?? "UTC"}
    />
  );
}

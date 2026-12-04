import { notFound } from "next/navigation";
import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission, reachesOthers } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { EmployeeDetailPage } from "./employee-detail-page";

export default async function CoreHrEmployeeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const result = await requireTenantSession(`/core-hr/employees/${id}`);

  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }

  const { session } = result;
  const canBrowseDirectory = reachesOthers(session, "employee:read");
  // Spec 34: anyone may open their own record (read-only); only the directory roles may open someone else's.
  const isOwnRecord = session.user.employeeId === id;

  if (!canBrowseDirectory && !isOwnRecord) {
    // Someone who may open only their own record gets what the API answers for anyone else's id: not found.
    if (hasPermission(session, "employee:read")) notFound();
    return (
      <div className="py-12">
        <ForbiddenState variant="role" />
      </div>
    );
  }

  if (!session.enabledModules.includes(ModuleCode.CoreHr)) {
    return (
      <div className="py-12">
        <ModuleLockedState />
      </div>
    );
  }

  // What the viewer may change comes back with the record (`canEdit`), decided by the API from their grants.
  return (
    <EmployeeDetailPage
      employeeId={id}
      canBrowseDirectory={canBrowseDirectory}
      canSeeDocuments={hasPermission(session, "document:view")}
      timeZone={session.tenant?.timezone ?? "UTC"}
    />
  );
}

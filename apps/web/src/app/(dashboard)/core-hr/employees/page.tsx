import { Suspense } from "react";
import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, LoadingState, ModuleLockedState } from "@/components/states";
import { hasPermission, reachesOthers } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { EmployeesPage } from "./employees-page";

export default async function CoreHrEmployeesPage() {
  const result = await requireTenantSession("/core-hr/employees");

  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }

  const { session } = result;

  if (!reachesOthers(session, "employee:read")) {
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

  return (
    // The list reads its filters from the URL (useSearchParams), which needs a Suspense boundary.
    <Suspense fallback={<LoadingState className="p-6" />}>
      <EmployeesPage canWrite={hasPermission(session, "employee:write")} canExport={hasPermission(session, "employee:export")} />
    </Suspense>
  );
}

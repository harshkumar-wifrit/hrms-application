import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission, reachesOthers } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { DocumentsPage } from "./documents-page";

export default async function CoreHrDocumentsPage() {
  const result = await requireTenantSession("/core-hr/documents");

  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }

  const { session } = result;

  // The lists span employees: an "own record only" grant opens the employee's own Documents tab, not this page.
  if (!reachesOthers(session, "document:view")) {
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

  return <DocumentsPage canManage={hasPermission(session, "document:manage")} timeZone={session.tenant?.timezone ?? "UTC"} />;
}

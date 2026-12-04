import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { OrgPage } from "./org-page";

export default async function CoreHrOrgPage() {
  const result = await requireTenantSession("/core-hr/org");

  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }

  const { session } = result;

  if (!hasPermission(session, "org:manage")) {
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

  return <OrgPage />;
}

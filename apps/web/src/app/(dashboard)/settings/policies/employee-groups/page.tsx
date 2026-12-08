import { ForbiddenState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { EmployeeGroupsPage } from "../employee-groups-page";

export default async function EmployeeGroupsRoute() {
  const result = await requireTenantSession("/settings/policies/employee-groups");
  if (!result.ok) return <div className="py-12"><ForbiddenState variant="platform-admin" /></div>;
  if (!hasPermission(result.session, "policy:configure")) return <div className="py-12"><ForbiddenState variant="role" /></div>;
  return <EmployeeGroupsPage timeZone={result.session.tenant?.timezone ?? "UTC"} />;
}

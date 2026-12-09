import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { AttendancePolicyList } from "../attendance-policy-list";

export default async function RegularizationRulesRoute() {
  const result = await requireTenantSession("/attendance/policies/regularization");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  if (!result.session.enabledModules.includes(ModuleCode.Attendance)) return <ModuleLockedState />;
  if (!hasPermission(result.session, "policy:configure")) return <ForbiddenState variant="role" />;
  return <AttendancePolicyList type="regularization" timeZone={result.session.tenant?.timezone ?? "UTC"} />;
}

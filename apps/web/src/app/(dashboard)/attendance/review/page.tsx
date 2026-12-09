import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { PunchReviewPage } from "./punch-review-page";

export default async function ReviewRoute() {
  const result = await requireTenantSession("/attendance/review");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  if (!result.session.enabledModules.includes(ModuleCode.Attendance)) return <ModuleLockedState />;
  if (!hasPermission(result.session, "attendance:approve")) return <ForbiddenState variant="role" />;
  return <PunchReviewPage timezone={result.session.tenant?.timezone ?? "UTC"} />;
}

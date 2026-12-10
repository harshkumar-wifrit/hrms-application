import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { PunchReviewPage } from "./punch-review-page";

export default async function ReviewRoute({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const result = await requireTenantSession("/attendance/review");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  if (!result.session.enabledModules.includes(ModuleCode.Attendance)) return <ModuleLockedState />;
  if (!hasPermission(result.session, "attendance:approve")) return <ForbiddenState variant="role" />;
  // A notification link may open the list already filtered (e.g. automatic clock-outs of one employee).
  const query = await searchParams;
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
  return <PunchReviewPage timezone={result.session.tenant?.timezone ?? "UTC"} initialFlag={one(query.flag)} initialEmployeeId={one(query.employeeId)} />;
}

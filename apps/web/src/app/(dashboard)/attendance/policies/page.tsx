import { redirect } from "next/navigation";
import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { resolveShiftPolicyTab } from "./shift-policy-tab";
import { ShiftsPoliciesPage } from "./shifts-policies-page";

// Spec 49: Attendance & Leave → Shifts & policies. Two tabs: Shifts (`shift:manage`, the default when held) and Roster
// (`attendance:read`, the API narrows it to the caller's scope). Someone with only roster access lands on Roster.
export default async function ShiftsPoliciesRoute({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const result = await requireTenantSession("/attendance/policies");
  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }
  const { session } = result;
  const canShifts = hasPermission(session, "shift:manage");
  const canRoster = hasPermission(session, "attendance:read");
  if (!canShifts && !canRoster) {
    return (
      <div className="py-12">
        <ForbiddenState variant="role" />
      </div>
    );
  }
  if (!session.enabledModules.includes(ModuleCode.Attendance)) {
    return (
      <div className="py-12">
        <ModuleLockedState />
      </div>
    );
  }
  // The open tab lives in the address bar (the sidebar highlights from it). A missing or unavailable tab is replaced by the one
  // the user gets, so the address always names the tab on screen.
  const { tab } = await searchParams;
  const requested = typeof tab === "string" ? tab : undefined;
  const resolved = resolveShiftPolicyTab(requested, { canShifts, canRoster });
  if (requested !== resolved) redirect(`/attendance/policies?tab=${resolved}`);
  return <ShiftsPoliciesPage canShifts={canShifts} canRoster={canRoster} canAssign={hasPermission(session, "roster:assign")} />;
}

import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission, reachesOthers } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { AttendanceRegisterPage } from "./register-page";

type Params = { view?: string; employeeId?: string; from?: string; to?: string };
const isoDate = (value: string | undefined) => value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;

export default async function AttendanceRoute({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const result = await requireTenantSession("/attendance");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  if (!result.session.enabledModules.includes(ModuleCode.Attendance)) return <ModuleLockedState />;
  // The register is HR's and managers' (spec 55); a `self` grant alone is one's own history at /ess/attendance, and the API
  // refuses the register's employee picker to it.
  if (!reachesOthers(result.session, "attendance:read")) return <ForbiddenState variant="role" />;
  return <AttendanceRegisterPage timezone={result.session.tenant?.timezone ?? "UTC"} canCorrect={hasPermission(result.session, "attendance:correct")}
    canOverride={hasPermission(result.session, "attendance:lock")}
    initial={{ view: ["live", "matrix", "daily", "exceptions"].includes(params.view ?? "") ? params.view as "live" | "matrix" | "daily" | "exceptions" : undefined,
      employeeId: params.employeeId?.slice(0, 64), from: isoDate(params.from), to: isoDate(params.to) }} />;
}

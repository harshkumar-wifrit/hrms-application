import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { EmployeeImport } from "./employee-import";

export default async function EmployeeImportPage({ searchParams }: { searchParams: Promise<{ batch?: string | string[] }> }) {
  const result = await requireTenantSession("/core-hr/import");
  if (!result.ok) return <div className="py-12"><ForbiddenState variant="platform-admin" /></div>;
  if (!hasPermission(result.session, "employee:import")) return <div className="py-12"><ForbiddenState variant="role" /></div>;
  if (!result.session.enabledModules.includes(ModuleCode.CoreHr)) return <div className="py-12"><ModuleLockedState /></div>;
  // `?batch=` opens one batch where it stands (the NT-24 notice links here when a commit fails).
  const { batch } = await searchParams;
  return <EmployeeImport initialBatchId={typeof batch === "string" && batch !== "" ? batch : undefined} />;
}

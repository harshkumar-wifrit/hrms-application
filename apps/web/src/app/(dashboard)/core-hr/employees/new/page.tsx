import { ModuleCode } from "@hrms/shared";
import { ForbiddenState, ModuleLockedState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { AddEmployeeWizard } from "./add-employee-wizard";

export default async function AddEmployeePage() {
  const result = await requireTenantSession("/core-hr/employees/new");

  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }

  const { session } = result;

  if (!session.enabledModules.includes(ModuleCode.CoreHr)) {
    return (
      <div className="py-12">
        <ModuleLockedState />
      </div>
    );
  }

  // Creating an employee needs `employee:write`; each sensitive section also needs its own field permission, and the
  // wizard disables the sections the viewer cannot write. The server checks every section again before it creates anything.
  if (!hasPermission(session, "employee:write")) {
    return (
      <div className="py-12">
        <ForbiddenState variant="role" />
      </div>
    );
  }

  return (
    <AddEmployeeWizard
      access={{
        bank: hasPermission(session, "field:bank:write"),
        statutory: hasPermission(session, "field:statutory_id:write"),
        medical: hasPermission(session, "field:medical:write"),
      }}
    />
  );
}

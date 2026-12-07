import { ForbiddenState } from "@/components/states";
import { requireTenantSession } from "@/lib/require-session";
import { MyRosterPage } from "./my-roster-page";

// Spec 49: the employee's own shift and roster, read-only. Needs no permission, only an employee record of one's own.
export default async function MyRosterRoute() {
  const result = await requireTenantSession("/ess/roster");
  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }
  if (!result.session.user.employeeId) {
    return (
      <div className="py-12">
        <ForbiddenState variant={result.session.user.owner ? "employees-only" : "role"} />
      </div>
    );
  }
  return <MyRosterPage />;
}

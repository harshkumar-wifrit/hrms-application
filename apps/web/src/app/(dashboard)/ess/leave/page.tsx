import { ForbiddenState } from "@/components/states";
import { requireTenantSession } from "@/lib/require-session";
import { MyLeavePage } from "./my-leave-page";

// Spec 48: the employee's own leave area. Holidays is its first tab; leave balances and applications (specs 58–60)
// join it when they are built. Needs no permission — only an employee record of one's own.
export default async function MyLeaveRoute() {
  const result = await requireTenantSession("/ess/leave");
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
  return <MyLeavePage />;
}

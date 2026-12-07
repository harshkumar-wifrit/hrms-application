import { ForbiddenState } from "@/components/states";
import { requireTenantSession } from "@/lib/require-session";
import { ResignationPage } from "./resignation-page";

export default async function ResignationRoute() {
  const result = await requireTenantSession("/ess/resignation");
  if (result.ok && result.session.user.owner) return <ForbiddenState variant="employees-only" />;
  if (!result.ok || !result.session.user.employeeId) return <ForbiddenState variant="role" />;
  return <ResignationPage />;
}

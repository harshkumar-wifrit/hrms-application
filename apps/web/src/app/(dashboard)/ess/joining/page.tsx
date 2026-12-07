import { ForbiddenState } from "@/components/states";
import { requireTenantSession } from "@/lib/require-session";
import { JoiningForm } from "./joining-form";

// Spec 46 (ONB-001): the joiner's own joining form. The one product page a joiner reaches before day one; the API
// decides who has a form (404 otherwise) and always uses the session's own record.
export default async function JoiningRoute() {
  const result = await requireTenantSession("/ess/joining");
  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }
  if (result.session.user.owner) {
    return (
      <div className="py-12">
        <ForbiddenState variant="employees-only" />
      </div>
    );
  }
  return <JoiningForm />;
}

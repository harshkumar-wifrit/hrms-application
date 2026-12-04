import { ForbiddenState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { AccessReviewPage } from "./access-review-page";

// Same door as Settings: the API (`role:manage`) is what actually enforces it; this renders the right state
// instead of a screen of failed requests. Like Settings, it belongs to no module.
export default async function AccessReviewRoute() {
  const result = await requireTenantSession("/settings/access-review");

  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }

  const { session } = result;

  if (!hasPermission(session, "role:manage")) {
    return (
      <div className="py-12">
        <ForbiddenState variant="role" />
      </div>
    );
  }

  return <AccessReviewPage timeZone={session.tenant?.timezone ?? "UTC"} currentUserId={session.user.id} />;
}

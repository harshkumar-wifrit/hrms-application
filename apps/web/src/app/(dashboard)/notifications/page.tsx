import { ForbiddenState } from "@/components/states";
import { requireTenantSession } from "@/lib/require-session";
import { NotificationsPage } from "./notifications-page";

// Everyone who is signed in to a tenant has an inbox — it holds only their own notifications, and the API
// scopes it the same way — so there is no permission to check here, only that this is a tenant session.
export default async function NotificationsRoute() {
  const result = await requireTenantSession("/notifications");

  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }

  return <NotificationsPage timeZone={result.session.tenant?.timezone ?? "UTC"} />;
}

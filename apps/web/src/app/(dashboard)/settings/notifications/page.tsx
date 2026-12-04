import { ForbiddenState } from "@/components/states";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { DeliveryLogTab } from "../delivery-log-tab";
import { NotificationCompanyCard } from "../notification-company-card";
import { NotificationTemplates } from "../notification-templates";

export default async function CompanyNotificationsPage() {
  const result = await requireTenantSession("/settings/notifications");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  if (!hasPermission(result.session, "settings:manage")) return <ForbiddenState variant="role" />;
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Company notification settings</h1>
      <NotificationCompanyCard />
      <NotificationTemplates />
      <DeliveryLogTab timeZone={result.session.tenant?.timezone ?? "UTC"} />
    </div>
  );
}

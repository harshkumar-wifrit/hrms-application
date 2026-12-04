import { ForbiddenState } from "@/components/states";
import Link from "next/link";
import { requireTenantSession } from "@/lib/require-session";
import { NotificationsTab } from "../../settings/notifications-tab";

export default async function AccountNotificationsPage() {
  const result = await requireTenantSession("/account/notifications");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">My notification settings</h1>
        <p className="text-sm text-muted-foreground">Choose how you receive optional notifications.</p>
        <Link href="/account/security" className="text-sm underline underline-offset-4">Password and security</Link>
      </div>
      <NotificationsTab />
    </div>
  );
}

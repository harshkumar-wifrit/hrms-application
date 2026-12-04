import Link from "next/link";
import { ForbiddenState } from "@/components/states";
import { requireTenantSession } from "@/lib/require-session";
import { SecurityTab } from "../../settings/security-tab";

export default async function AccountSecurityPage() {
  const result = await requireTenantSession("/account/security");
  if (!result.ok) return <ForbiddenState variant="platform-admin" />;
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">My security settings</h1>
        <Link href="/account/notifications" className="text-sm underline underline-offset-4">Notification settings</Link>
      </div>
      <SecurityTab timeZone={result.session.tenant?.timezone ?? "UTC"} canManagePolicy={false} userEmail={result.session.user.email} />
    </div>
  );
}

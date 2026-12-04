import { ForbiddenState } from "@/components/states";
import { redirect } from "next/navigation";
import { hasPermission } from "@/lib/access";
import { requireTenantSession } from "@/lib/require-session";
import { SettingsPage } from "./settings-page";

// Every signed-in user of a tenant reaches this page, because every user has notification preferences (spec 30).
// What else they see is decided tab by tab on their own permission (spec 26a): `settings:manage` opens Company,
// Users, Subscription and the delivery log; `role:assign`, `role:manage`, `policy:configure` and `audit:read` each open theirs (the
// Auditor arrives with `audit:read` alone). The API is what actually enforces every one of those; this just renders
// the right tabs instead of a screen full of failed requests. Settings belongs to no module, so there is
// deliberately no module-locked check here.
export default async function SettingsRoute({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const result = await requireTenantSession("/settings");

  if (!result.ok) {
    return (
      <div className="py-12">
        <ForbiddenState variant="platform-admin" />
      </div>
    );
  }

  const { session } = result;
  const { tab } = await searchParams;
  if (tab === "notifications") redirect("/account/notifications");
  if (tab === "delivery-log" && hasPermission(session, "settings:manage")) redirect("/settings/notifications");

  return (
    <SettingsPage
      companyName={session.tenant?.name ?? "your company"}
      timeZone={session.tenant?.timezone ?? "UTC"}
      currentUserId={session.user.id}
      currentUserEmail={session.user.email}
      canManageCompany={hasPermission(session, "settings:manage")}
      canAssignRoles={hasPermission(session, "role:assign")}
      canManageRoles={hasPermission(session, "role:manage")}
      canConfigurePolicies={hasPermission(session, "policy:configure")}
      canReadAudit={hasPermission(session, "audit:read")}
      canExportAudit={hasPermission(session, "audit:export")}
      canConfigureApprovals={hasPermission(session, "approval:configure")}
      canConfigureOnboarding={hasPermission(session, "onboarding:configure")}
      requestedTab={typeof tab === "string" ? tab : undefined}
    />
  );
}

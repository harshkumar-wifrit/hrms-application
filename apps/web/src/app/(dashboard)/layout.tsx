import type { ReactNode } from "react";
import { Role } from "@hrms/shared";
import { DashboardShell } from "@/components/shell/dashboard-shell";
import { getSession } from "@/lib/session";
import { TENANT_NAV, visibleNavGroups } from "@/lib/nav-config";

// Each page underneath still runs its own requireTenantSession()/requireAnySession() guard
// (unchanged from spec 07) so redirects and 403s keep their exact per-page `next=` target.
// This layout only decides whether to wrap that page in the tenant shell.
// A required second factor that is not set up yet leaves a restricted session (spec 32): the page underneath redirects to
// /mfa-setup, so no shell is drawn around it — its calls would all be refused.
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const session = await getSession();

  if (!session || session.user.mfa.enrollmentRequired || session.user.role === Role.PlatformAdmin) {
    return <>{children}</>;
  }

  const groups = visibleNavGroups(TENANT_NAV, session);

  return (
    <DashboardShell groups={groups} session={session} brand={session.tenant?.name ?? "HRMS"}>
      {children}
    </DashboardShell>
  );
}

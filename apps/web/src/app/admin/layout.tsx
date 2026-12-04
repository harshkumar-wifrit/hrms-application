import type { ReactNode } from "react";
import { Role } from "@hrms/shared";
import { DashboardShell } from "@/components/shell/dashboard-shell";
import { getSession } from "@/lib/session";
import { PLATFORM_NAV, visibleNavGroups } from "@/lib/nav-config";

// Mirrors (dashboard)/layout.tsx: each page under /admin keeps its own requirePlatformSession()
// guard for redirects/403s, this layout only decides whether to wrap it in the platform shell.
// A required second factor that is not set up yet leaves a restricted session (spec 32): the page underneath redirects to
// /mfa-setup, so no shell is drawn around it — its calls would all be refused.
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const session = await getSession();

  if (!session || session.user.mfa.enrollmentRequired || session.user.role !== Role.PlatformAdmin) {
    return <>{children}</>;
  }

  const groups = visibleNavGroups(PLATFORM_NAV, session);

  return (
    <DashboardShell groups={groups} session={session} brand="HRMS Platform">
      {children}
    </DashboardShell>
  );
}

import type { ReactNode } from "react";
import type { Session } from "@hrms/shared";
import { SidebarNav } from "@/components/shell/sidebar-nav";
import { Topbar } from "@/components/shell/topbar";
import type { NavGroup } from "@/lib/nav-config";

export function DashboardShell({
  groups,
  session,
  brand,
  children,
}: {
  groups: NavGroup[];
  session: Session;
  brand: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-screen">
      <SidebarNav groups={groups} session={session} brand={brand} />
      <div className="flex min-h-screen min-w-0 flex-1 flex-col">
        <Topbar groups={groups} session={session} brand={brand} />
        <main className="flex-1 px-4 py-6 md:px-6">
          <div className="mx-auto max-w-[1400px]">{children}</div>
        </main>
      </div>
    </div>
  );
}

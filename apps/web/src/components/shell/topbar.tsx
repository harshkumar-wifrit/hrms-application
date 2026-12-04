import type { Session } from "@hrms/shared";
import { MobileNav } from "@/components/shell/mobile-nav";
import { ShellBreadcrumb } from "@/components/shell/breadcrumb";
import { NotificationBell } from "@/components/notifications/notification-bell";
import type { NavGroup } from "@/lib/nav-config";

export function Topbar({ groups, session, brand }: { groups: NavGroup[]; session: Session; brand: string }) {
  return (
    <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur supports-backdrop-filter:bg-background/60 md:px-6">
      <MobileNav groups={groups} session={session} brand={brand} />
      <ShellBreadcrumb groups={groups} />
      {/* A platform admin has no tenant and so no inbox; the bell is for tenant users only. */}
      {session.tenant && (
        <div className="ml-auto flex items-center gap-1">
          <NotificationBell timeZone={session.tenant.timezone} />
        </div>
      )}
    </header>
  );
}

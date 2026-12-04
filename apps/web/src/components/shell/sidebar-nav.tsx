import type { Session } from "@hrms/shared";
import { SidebarContent } from "@/components/shell/sidebar-content";
import type { NavGroup } from "@/lib/nav-config";

export function SidebarNav({ groups, session, brand }: { groups: NavGroup[]; session: Session; brand: string }) {
  return (
    <aside className="sticky top-0 hidden h-screen w-64 shrink-0 flex-col border-r bg-sidebar md:flex">
      <div className="flex h-14 shrink-0 items-center border-b px-4">
        <span className="font-heading text-sm font-semibold text-sidebar-foreground">{brand}</span>
      </div>
      <SidebarContent groups={groups} session={session} />
    </aside>
  );
}

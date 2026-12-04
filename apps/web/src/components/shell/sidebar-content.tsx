import type { Session } from "@hrms/shared";
import { NavList } from "@/components/shell/nav-list";
import { ThemeToggle } from "@/components/theme-toggle";
import { SignOutButton } from "@/components/auth/sign-out-button";
import type { NavGroup } from "@/lib/nav-config";

const ROLE_LABELS: Record<Session["user"]["role"], string> = {
  platform_admin: "Platform Admin",
  tenant_admin: "Tenant Admin",
  hr: "HR",
  manager: "Manager",
  employee: "Employee",
};

// Shared by the desktop <aside> and the mobile drawer so both carry the same user card,
// nav, theme toggle and sign-out — the drawer is the mobile sidebar, not a stripped-down copy.
export function SidebarContent({
  groups,
  session,
  onNavigate,
}: {
  groups: NavGroup[];
  session: Session;
  onNavigate?: () => void;
}) {
  const displayName = session.user.employeeName ?? session.user.email;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-col gap-0.5 border-b px-4 py-3">
        <p className="truncate text-sm font-medium text-sidebar-foreground">{displayName}</p>
        <p className="truncate text-xs text-muted-foreground">
          {ROLE_LABELS[session.user.role]}
          {session.user.employeeCode ? ` · ${session.user.employeeCode}` : ""}
        </p>
      </div>
      <div className="flex-1 overflow-y-auto px-2 py-3">
        <NavList groups={groups} onNavigate={onNavigate} />
      </div>
      <div className="flex items-center justify-between border-t px-4 py-3">
        <ThemeToggle />
        <SignOutButton />
      </div>
    </div>
  );
}

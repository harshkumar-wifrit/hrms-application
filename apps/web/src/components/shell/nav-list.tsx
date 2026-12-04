"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  LayoutDashboard,
  CircleUserRound,
  Users,
  Network,
  FileText,
  FileUp,
  CalendarCheck,
  Plane,
  Fingerprint,
  Clock,
  ChartColumn,
  Settings,
  Building2,
  ListChecks,
  ReceiptIndianRupee,
  Bell,
  ShieldCheck,
  ClipboardCheck,
  UserPlus,
} from "lucide-react";
import type { NavGroup, NavIconName } from "@/lib/nav-config";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { apiClient } from "@/lib/api-client";
import type { ApprovalInboxResponse } from "@hrms/shared";

// Icon components are only resolvable here — a Server Component can hand this list a string
// identifier (see NavIconName), never the component reference itself.
const ICONS: Record<NavIconName, LucideIcon> = {
  "layout-dashboard": LayoutDashboard,
  "circle-user-round": CircleUserRound,
  users: Users,
  network: Network,
  "file-up": FileUp,
  "file-text": FileText,
  "calendar-check": CalendarCheck,
  plane: Plane,
  fingerprint: Fingerprint,
  clock: Clock,
  "chart-column": ChartColumn,
  settings: Settings,
  "building-2": Building2,
  "list-checks": ListChecks,
  "receipt-indian-rupee": ReceiptIndianRupee,
  bell: Bell,
  "shield-check": ShieldCheck,
  "clipboard-check": ClipboardCheck,
  "user-plus": UserPlus,
};

export function NavList({ groups, onNavigate }: { groups: NavGroup[]; onNavigate?: () => void }) {
  const pathname = usePathname();
  const [pendingRequests, setPendingRequests] = useState<number | null>(null);

  // Only when Requests is in the nav: a pre-joiner (spec 46) has no Requests item, and the API would refuse the call.
  const showsRequests = groups.some((group) => group.items.some((item) => item.id === "requests"));

  useEffect(() => {
    if (!showsRequests) return;
    let ignore = false;
    apiClient<ApprovalInboxResponse>("/api/approvals/inbox?status=pending")
      .then((result) => { if (!ignore) setPendingRequests(result.items.length + (result.nextCursor ? 1 : 0)); })
      .catch(() => { if (!ignore) setPendingRequests(null); });
    return () => { ignore = true; };
  }, [pathname, showsRequests]);

  return (
    <nav className="flex flex-col gap-4">
      {groups.map((group) => (
        <div key={group.label} className="flex flex-col gap-1">
          <p className="px-2 text-xs font-medium text-muted-foreground">{group.label}</p>
          {group.items.map((item) => {
            const Icon = ICONS[item.icon];

            if (!item.built) {
              return (
                <Tooltip key={item.id}>
                  <TooltipTrigger
                    render={
                      <span
                        aria-disabled="true"
                        tabIndex={0}
                        className="flex cursor-not-allowed items-center gap-2 rounded-md px-2 py-1.5 text-sm text-muted-foreground opacity-50"
                      />
                    }
                  >
                    <Icon className="size-4" />
                    <span>{item.label}</span>
                  </TooltipTrigger>
                  <TooltipContent>Coming soon</TooltipContent>
                </Tooltip>
              );
            }

            const isActive = pathname === item.href;

            return (
              <Link
                key={item.id}
                href={item.href}
                onClick={onNavigate}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-foreground transition-colors hover:bg-sidebar-accent",
                  isActive && "bg-sidebar-accent font-medium text-sidebar-accent-foreground",
                )}
              >
                <Icon className="size-4" />
                <span>{item.label}</span>
                {item.id === "requests" && pendingRequests !== null && pendingRequests > 0 && (
                  <span aria-label={`${pendingRequests > 50 ? "50 or more" : pendingRequests} pending approvals`} className="ml-auto min-w-5 rounded-full bg-primary px-1.5 py-0.5 text-center text-[10px] font-medium text-primary-foreground">
                    {pendingRequests > 50 ? "50+" : pendingRequests}
                  </span>
                )}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

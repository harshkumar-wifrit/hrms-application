import type { ReactNode } from "react";
import type { OrgUnitStatus } from "@hrms/shared";
import { StatusBadge } from "@/components/status-badge";
import { cn } from "@/lib/utils";

export const employeeCountText = (count: number): string => `${count} active employee${count === 1 ? "" : "s"}`;

/**
 * The phone layout of the org-structure tables. Four or five columns plus an actions column don't fit in
 * 390px, and a clipped table hides exactly the things you came to tap (status, edit, deactivate), so under
 * `md` each row becomes a stacked block and the table is hidden.
 */
export function OrgUnitMobileList({ children }: { children: ReactNode }) {
  return <ul className="divide-y md:hidden">{children}</ul>;
}

/** A heading between rows, e.g. the legal entity a group of branches belongs to. */
export function OrgUnitMobileGroup({ children }: { children: ReactNode }) {
  return <li className="bg-muted/40 px-2 py-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">{children}</li>;
}

export function OrgUnitMobileRow({
  title,
  code,
  subtitle,
  meta,
  status,
  inactive,
  actions,
}: {
  title: string;
  code?: string | null;
  subtitle?: string | null;
  meta: string;
  status: OrgUnitStatus;
  inactive: boolean;
  actions: ReactNode;
}) {
  return (
    <li className={cn("flex items-start justify-between gap-3 px-2 py-3", inactive && "text-muted-foreground")}>
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-medium wrap-break-word">
          {title}
          {code && <span className="ml-2 font-mono text-xs text-muted-foreground">{code}</span>}
        </p>
        {subtitle && <p className="text-xs wrap-break-word text-muted-foreground">{subtitle}</p>}
        <p className="text-xs text-muted-foreground">{meta}</p>
        <StatusBadge status={status} label={status === "active" ? "Active" : "Inactive"} />
      </div>
      <div className="shrink-0">{actions}</div>
    </li>
  );
}

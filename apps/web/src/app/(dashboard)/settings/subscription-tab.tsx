"use client";

import { Package } from "lucide-react";
import type { SubscriptionModule, SubscriptionResponse } from "@hrms/shared";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState, LoadingState } from "@/components/states";
import { cn } from "@/lib/utils";
import { formatSubscriptionDate, moduleStatusLabel } from "@/app/admin/tenants/[id]/module-status";
import { FailureView } from "./failure-view";
import { useApiResource } from "./use-api-resource";

// Same display rule as the platform console (spec 10): warn past 90%, never enforce.
const SEAT_WARNING_RATIO = 0.9;

function Seats({ module }: { module: SubscriptionModule }) {
  if (module.seatLimit === null) {
    return <span className="text-muted-foreground">{module.seatsUsed} / no limit</span>;
  }
  const isNearLimit = module.seatsUsed / module.seatLimit > SEAT_WARNING_RATIO;
  return (
    <span className={cn("tabular-nums", isNearLimit && "font-medium text-warning")}>
      {module.seatsUsed} / {module.seatLimit}
    </span>
  );
}

/**
 * The tenant's own subscriptions, read-only. There is deliberately no edit control and no price:
 * only the Platform Admin changes a subscription, and billing is off-platform.
 */
export function SubscriptionTab() {
  const { data, failure, reload } = useApiResource<SubscriptionResponse>("/api/settings/subscription");

  if (failure) return <FailureView failure={failure} onRetry={reload} />;
  if (!data) return <LoadingState />;

  if (data.modules.length === 0) {
    return (
      <EmptyState
        icon={Package}
        title="No modules yet"
        description="Your account manager adds modules to your subscription."
      />
    );
  }

  return (
    <Card className="gap-0 py-0">
      {/* Narrow screens: one block per module, so Seats is never off-screen. */}
      <ul className="divide-y md:hidden">
        {data.modules.map((module) => (
          <li key={module.moduleCode} className="space-y-2 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{module.moduleName}</span>
              <StatusBadge status={module.effectiveStatus} label={moduleStatusLabel(module)} />
            </div>
            <dl className="grid grid-cols-[minmax(0,6rem)_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Valid until</dt>
              <dd className="tabular-nums">{formatSubscriptionDate(module.endsAt)}</dd>
              <dt className="text-muted-foreground">Seats</dt>
              <dd>
                <Seats module={module} />
              </dd>
            </dl>
          </li>
        ))}
      </ul>

      <div className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Module</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Valid until</TableHead>
              <TableHead>Seats</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.modules.map((module) => (
              <TableRow key={module.moduleCode}>
                <TableCell className="font-medium">{module.moduleName}</TableCell>
                <TableCell>
                  <StatusBadge status={module.effectiveStatus} label={moduleStatusLabel(module)} />
                </TableCell>
                {/* A date-only value stored as UTC midnight: shown as-is, never shifted by a timezone. */}
                <TableCell className="whitespace-nowrap tabular-nums">{formatSubscriptionDate(module.endsAt)}</TableCell>
                <TableCell>
                  <Seats module={module} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="border-t p-3 text-xs text-muted-foreground">To add modules or seats, contact your account manager.</p>
    </Card>
  );
}

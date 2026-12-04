"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import type { TenantDetail, TenantDetailResponse, TenantModuleDetail } from "@hrms/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/status-badge";
import { ErrorState, LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { ModuleEditSheet } from "./module-edit-sheet";
import {
  BILLING_BASIS_LABELS,
  formatSubscriptionDate,
  moduleStatusLabel,
} from "./module-status";

const SEAT_WARNING_RATIO = 0.9;

const TENANT_STATUS_LABELS: Record<string, string> = {
  active: "Active",
  trial: "Trial",
  suspended: "Suspended",
  offboarding: "Offboarding",
};

function formatCreatedAt(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone });
}

function formatPrice(price: number | null): string {
  return price === null ? "—" : price.toLocaleString("en-IN");
}

function SeatUsage({ module }: { module: TenantModuleDetail }) {
  if (module.seatLimit === null) {
    return <span className="text-muted-foreground">{module.seatsUsed} / no limit</span>;
  }
  const isNearLimit = module.seatsUsed / module.seatLimit > SEAT_WARNING_RATIO;
  return (
    <span className={cn(isNearLimit && "font-medium text-warning")}>
      {module.seatsUsed} / {module.seatLimit}
      {module.seatsUsed > module.seatLimit && <span className="ml-1 text-xs">over limit</span>}
    </span>
  );
}

export function TenantDetailPage({ tenantId }: { tenantId: string }) {
  const [tenant, setTenant] = useState<TenantDetail | null>(null);
  const [error, setError] = useState<{ message: string; notFound: boolean } | null>(null);
  const [editing, setEditing] = useState<TenantModuleDetail | null>(null);
  const [confirmDisable, setConfirmDisable] = useState<TenantModuleDetail | null>(null);
  const [pendingCode, setPendingCode] = useState<string | null>(null);

  const describeError = (err: unknown) => ({
    message: err instanceof ApiError ? err.message : "Something went wrong. Try again.",
    notFound: err instanceof ApiError && err.status === 404,
  });

  // Manual refresh after a toggle/edit/retry — a plain setState call from an event handler.
  const reload = useCallback(async () => {
    try {
      const response = await apiClient<TenantDetailResponse>(`/api/tenants/${tenantId}`);
      setTenant(response.tenant);
      setError(null);
    } catch (err) {
      setError(describeError(err));
    }
  }, [tenantId]);

  // Initial fetch — every setState happens inside .then/.catch, never synchronously in the effect body.
  useEffect(() => {
    let ignore = false;

    apiClient<TenantDetailResponse>(`/api/tenants/${tenantId}`)
      .then((response) => {
        if (!ignore) {
          setTenant(response.tenant);
          setError(null);
        }
      })
      .catch((err) => {
        if (!ignore) setError(describeError(err));
      });

    return () => {
      ignore = true;
    };
  }, [tenantId]);

  async function setModuleEnabled(module: TenantModuleDetail, enabled: boolean) {
    setPendingCode(module.moduleCode);
    try {
      await apiClient<{ ok: true }>(`/api/tenants/${tenantId}/modules/${module.moduleCode}/toggle`, {
        method: "PATCH",
        body: { enabled },
      });
      toast.success(`${module.moduleName} ${enabled ? "enabled" : "disabled"}`, {
        description: enabled ? "Access is restored on the tenant's next request." : "Menu and API access removed immediately.",
      });
      await reload();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not update the module.");
    } finally {
      setPendingCode(null);
    }
  }

  if (error) {
    return (
      <div className="space-y-4 p-6">
        <BackLink />
        <ErrorState
          message={error.notFound ? "This tenant doesn't exist." : error.message}
          onRetry={error.notFound ? undefined : reload}
        />
      </div>
    );
  }

  if (!tenant) {
    return (
      <div className="space-y-4 p-6">
        <BackLink />
        <LoadingState />
      </div>
    );
  }

  const counts = [
    { label: "Employees", value: tenant.counts.employees },
    { label: "Users", value: tenant.counts.users },
    { label: "Devices", value: tenant.counts.devices },
    { label: "Active modules", value: tenant.counts.activeModules },
  ];

  return (
    <div className="space-y-6 p-6">
      <BackLink />

      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold">{tenant.name}</h1>
          <StatusBadge status={tenant.status} label={TENANT_STATUS_LABELS[tenant.status] ?? tenant.status} />
        </div>
        <p className="text-sm text-muted-foreground">
          <span className="font-mono">{tenant.slug}</span> · {tenant.timezone} · since{" "}
          {formatCreatedAt(tenant.createdAt, tenant.timezone)}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {counts.map((count) => (
          <Card key={count.label} size="sm">
            <CardContent>
              <div className="text-xs text-muted-foreground">{count.label}</div>
              <div className="text-2xl font-semibold">{count.value}</div>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="rounded-xl border">
        <div className="border-b p-3">
          <h2 className="text-sm font-medium">Modules &amp; subscription</h2>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Enabled</TableHead>
              <TableHead>Module</TableHead>
              <TableHead>Plan</TableHead>
              <TableHead className="text-right">Price (₹)</TableHead>
              <TableHead>Billing basis</TableHead>
              <TableHead className="text-right">Seats</TableHead>
              <TableHead>Valid</TableHead>
              <TableHead>Grace</TableHead>
              <TableHead>Status</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {tenant.modules.map((module) => (
              <TableRow key={module.moduleCode}>
                <TableCell>
                  <Switch
                    checked={module.storedStatus !== "suspended"}
                    disabled={pendingCode === module.moduleCode}
                    aria-label={`${module.moduleName} enabled`}
                    onCheckedChange={(checked) => {
                      if (checked) void setModuleEnabled(module, true);
                      else setConfirmDisable(module);
                    }}
                  />
                </TableCell>
                <TableCell>
                  <div className="font-medium">{module.moduleName}</div>
                  <div className="font-mono text-xs text-muted-foreground">{module.moduleCode}</div>
                </TableCell>
                <TableCell>{module.plan ?? "—"}</TableCell>
                <TableCell className="text-right">{formatPrice(module.price)}</TableCell>
                <TableCell>{BILLING_BASIS_LABELS[module.billingBasis]}</TableCell>
                <TableCell className="text-right">
                  <SeatUsage module={module} />
                </TableCell>
                <TableCell className="text-sm">
                  {formatSubscriptionDate(module.startsAt)} – {formatSubscriptionDate(module.endsAt)}
                </TableCell>
                <TableCell>{module.graceDays === 0 ? "—" : `${module.graceDays} d`}</TableCell>
                <TableCell>
                  <StatusBadge status={module.effectiveStatus} label={moduleStatusLabel(module)} />
                </TableCell>
                <TableCell className="text-right">
                  <Button variant="ghost" size="sm" onClick={() => setEditing(module)}>
                    Edit
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ModuleEditSheet
        tenantId={tenant.id}
        tenantName={tenant.name}
        module={editing}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        onSaved={reload}
      />

      <AlertDialog open={confirmDisable !== null} onOpenChange={(open) => !open && setConfirmDisable(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disable {confirmDisable?.moduleName}?</AlertDialogTitle>
            <AlertDialogDescription>
              {tenant.name} loses this module&apos;s menu and API access on their next request. Their data is kept and
              returns if you enable it again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (confirmDisable) void setModuleEnabled(confirmDisable, false);
                setConfirmDisable(null);
              }}
            >
              Disable
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function BackLink() {
  return (
    <Link
      href="/admin/tenants"
      className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" /> Tenants
    </Link>
  );
}

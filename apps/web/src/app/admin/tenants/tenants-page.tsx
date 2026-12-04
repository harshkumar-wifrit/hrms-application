"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Building2 } from "lucide-react";
import type { TenantListItem, TenantListResponse, TenantStatus } from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { NewTenantSheet } from "./new-tenant-sheet";

const STATUS_FILTERS: { value: TenantStatus | "all"; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "trial", label: "Trial" },
  { value: "suspended", label: "Suspended" },
  { value: "offboarding", label: "Offboarding" },
];

const STATUS_LABELS: Record<string, string> = {
  active: "Active",
  trial: "Trial",
  suspended: "Suspended",
  offboarding: "Offboarding",
  expiring: "Expiring",
  expired: "Expired",
  grace: "Grace",
};

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function tenantsQuery(search: string, status: TenantStatus | "all"): string {
  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (status !== "all") params.set("status", status);
  const query = params.toString();
  return query ? `?${query}` : "";
}

function fetchTenants(search: string, status: TenantStatus | "all"): Promise<TenantListItem[]> {
  return apiClient<TenantListResponse>(`/api/tenants${tenantsQuery(search, status)}`).then((response) => response.items);
}

export function TenantsPage() {
  const [tenants, setTenants] = useState<TenantListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [status, setStatus] = useState<TenantStatus | "all">("all");
  const [sheetOpen, setSheetOpen] = useState(false);

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(handle);
  }, [search]);

  // The manual-trigger counterpart of the effect below (retry button, post-create refresh) — a
  // plain setState call from an event handler, not a setState call from inside an effect.
  const load = useCallback(async () => {
    setError(null);
    setTenants(null);
    try {
      setTenants(await fetchTenants(debouncedSearch, status));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    }
  }, [debouncedSearch, status]);

  // Fetches on mount and whenever the search/status filters change. Every setState call here
  // happens inside a .then/.catch callback, never synchronously in the effect body — the latter
  // trips react-hooks/set-state-in-effect (see React's data-fetching-effect docs). As a result a
  // filter change doesn't flash the loading skeleton; the table keeps showing the previous results
  // until the new ones arrive, then swaps — only the very first load shows LoadingState.
  useEffect(() => {
    let ignore = false;

    fetchTenants(debouncedSearch, status)
      .then((items) => {
        if (!ignore) {
          setTenants(items);
          setError(null);
        }
      })
      .catch((err) => {
        if (!ignore) setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
      });

    return () => {
      ignore = true;
    };
  }, [debouncedSearch, status]);

  const isFiltered = debouncedSearch.length > 0 || status !== "all";

  return (
    <div className="space-y-6 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Tenants</h1>
          <p className="text-sm text-muted-foreground">Client firms on the platform.</p>
        </div>
        <Button onClick={() => setSheetOpen(true)}>New tenant</Button>
      </div>

      <div className="rounded-xl border">
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <Input
            placeholder="Search tenants"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="w-64"
            aria-label="Search tenants"
          />
          <Select value={status} onValueChange={(value) => setStatus(value as TenantStatus | "all")}>
            <SelectTrigger className="w-40" aria-label="Status">
              <SelectValue>
                {(value: TenantStatus | "all") => STATUS_FILTERS.find((filter) => filter.value === value)?.label ?? value}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {STATUS_FILTERS.map((filter) => (
                <SelectItem key={filter.value} value={filter.value}>
                  {filter.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {tenants === null && !error && <LoadingState className="p-4" />}

        {error && <ErrorState message={error} onRetry={load} className="m-4" />}

        {tenants !== null && !error && tenants.length === 0 && isFiltered && (
          <p className="p-8 text-center text-sm text-muted-foreground">No tenants match your search.</p>
        )}

        {tenants !== null && !error && tenants.length === 0 && !isFiltered && (
          <EmptyState
            icon={Building2}
            title="No tenants yet"
            description="Create the first client firm to start onboarding."
            action={{ label: "New tenant", onClick: () => setSheetOpen(true) }}
            className="m-4"
          />
        )}

        {tenants !== null && !error && tenants.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Tenant</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Employees</TableHead>
                <TableHead className="text-right">Active modules</TableHead>
                <TableHead>Subscription</TableHead>
                <TableHead>Created</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tenants.map((tenant) => (
                <TableRow key={tenant.id}>
                  <TableCell>
                    <Link href={`/admin/tenants/${tenant.id}`} className="font-medium hover:underline">
                      {tenant.name}
                    </Link>
                    <div className="text-xs text-muted-foreground">{tenant.slug}</div>
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={tenant.status} label={STATUS_LABELS[tenant.status] ?? tenant.status} />
                  </TableCell>
                  <TableCell className="text-right">{tenant.employeeCount}</TableCell>
                  <TableCell className="text-right">{tenant.activeModuleCount}</TableCell>
                  <TableCell>
                    {tenant.subscriptionStatus ? (
                      <StatusBadge
                        status={tenant.subscriptionStatus}
                        label={STATUS_LABELS[tenant.subscriptionStatus] ?? tenant.subscriptionStatus}
                      />
                    ) : (
                      <span className="text-sm text-muted-foreground">No modules</span>
                    )}
                  </TableCell>
                  <TableCell>{formatDate(tenant.createdAt)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <NewTenantSheet open={sheetOpen} onOpenChange={setSheetOpen} onCreated={load} />
    </div>
  );
}

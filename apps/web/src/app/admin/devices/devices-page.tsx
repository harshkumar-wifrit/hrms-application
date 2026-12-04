"use client";

import { useCallback, useEffect, useState } from "react";
import { Fingerprint, Pencil, Plus, ShieldAlert } from "lucide-react";
import type {
  DeviceHealth,
  DeviceListItem,
  DeviceListResponse,
  TenantListItem,
  TenantListResponse,
  UnknownSnItem,
  UnknownSnResponse,
} from "@hrms/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { env } from "@/lib/env";
import { DeviceDialog } from "./device-dialog";
import { formatDateTime, formatLastSeen } from "./device-format";

type TabValue = "registered" | "unknown";

const HEALTH_LABELS: Record<DeviceHealth, string> = { online: "Online", stale: "Stale", offline: "Offline" };

const STATUS_FILTERS: { value: DeviceHealth | "all"; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "online", label: HEALTH_LABELS.online },
  { value: "stale", label: HEALTH_LABELS.stale },
  { value: "offline", label: HEALTH_LABELS.offline },
];

// What the register/edit dialog is open for: a blank register form, a register form pre-filled from
// the Unknown SN tab, or an edit of an existing device.
type DialogTarget = { device: DeviceListItem | null; initialSerial?: string };

const messageOf = (err: unknown): string => (err instanceof ApiError ? err.message : "Something went wrong. Try again.");

function devicesQuery(search: string, tenantId: string, status: DeviceHealth | "all"): string {
  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (tenantId !== "all") params.set("tenantId", tenantId);
  if (status !== "all") params.set("status", status);
  const query = params.toString();
  return query ? `?${query}` : "";
}

const fetchDevices = (search: string, tenantId: string, status: DeviceHealth | "all") =>
  apiClient<DeviceListResponse>(`/api/devices${devicesQuery(search, tenantId, status)}`);

const fetchUnknown = () => apiClient<UnknownSnResponse>("/api/devices/unknown").then((response) => response.items);

export function DevicesPage() {
  const [tab, setTab] = useState<TabValue>("registered");
  const [devices, setDevices] = useState<DeviceListResponse | null>(null);
  const [devicesError, setDevicesError] = useState<string | null>(null);
  const [unknown, setUnknown] = useState<UnknownSnItem[] | null>(null);
  const [unknownError, setUnknownError] = useState<string | null>(null);
  const [tenants, setTenants] = useState<TenantListItem[] | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [tenantFilter, setTenantFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<DeviceHealth | "all">("all");
  const [dialog, setDialog] = useState<DialogTarget | null>(null);

  const serverUrl = `${env.NEXT_PUBLIC_API_URL.replace(/\/+$/, "")}/iclock/`;

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(handle);
  }, [search]);

  // The manual-trigger counterparts of the effects below (retry buttons, refresh after a save) —
  // plain setState calls from event handlers, not setState calls from inside an effect.
  const loadDevices = useCallback(async () => {
    setDevicesError(null);
    try {
      setDevices(await fetchDevices(debouncedSearch, tenantFilter, statusFilter));
    } catch (err) {
      setDevicesError(messageOf(err));
    }
  }, [debouncedSearch, tenantFilter, statusFilter]);

  const loadUnknown = useCallback(async () => {
    setUnknownError(null);
    try {
      setUnknown(await fetchUnknown());
    } catch (err) {
      setUnknownError(messageOf(err));
    }
  }, []);

  // Fetches on mount and whenever a filter changes. Every setState is inside a .then/.catch, never
  // synchronously in the effect body (react-hooks/set-state-in-effect) — so a filter change keeps the
  // previous rows on screen until the new ones arrive; only the first load shows the skeleton.
  useEffect(() => {
    let ignore = false;

    fetchDevices(debouncedSearch, tenantFilter, statusFilter)
      .then((response) => {
        if (!ignore) {
          setDevices(response);
          setDevicesError(null);
        }
      })
      .catch((err) => {
        if (!ignore) setDevicesError(messageOf(err));
      });

    return () => {
      ignore = true;
    };
  }, [debouncedSearch, tenantFilter, statusFilter]);

  useEffect(() => {
    let ignore = false;

    fetchUnknown()
      .then((items) => {
        if (!ignore) {
          setUnknown(items);
          setUnknownError(null);
        }
      })
      .catch((err) => {
        if (!ignore) setUnknownError(messageOf(err));
      });

    // The tenant list feeds the filter and the dialog; if it fails the dialog just stays disabled.
    apiClient<TenantListResponse>("/api/tenants")
      .then((response) => {
        if (!ignore) setTenants(response.items);
      })
      .catch(() => undefined);

    return () => {
      ignore = true;
    };
  }, []);

  // A registration removes a row from the Unknown SN list and adds one to the registry; a reassign
  // changes the tenant column. Re-reading both is simpler and safer than patching either list.
  function handleSaved() {
    void loadDevices();
    void loadUnknown();
  }

  const isFiltered = debouncedSearch.length > 0 || tenantFilter !== "all" || statusFilter !== "all";
  const now = new Date();

  return (
    <div className="min-w-0 space-y-6 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Biometric devices</h1>
          <p className="text-sm text-muted-foreground">
            Only registered serial numbers can push punches. Server URL to enter in the device&apos;s own settings:{" "}
            <span className="font-mono break-all text-foreground">{serverUrl}</span>
          </p>
        </div>
        <Button onClick={() => setDialog({ device: null })}>
          <Plus /> Register device
        </Button>
      </div>

      <Tabs value={tab} onValueChange={(value) => setTab(value as TabValue)}>
        <TabsList>
          <TabsTrigger value="registered">
            Registered
            {devices && <Badge variant="secondary">{devices.total}</Badge>}
          </TabsTrigger>
          <TabsTrigger value="unknown">
            Unknown SNs
            {unknown && unknown.length > 0 && <Badge className="bg-warning-soft text-warning">{unknown.length}</Badge>}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="registered" className="rounded-xl border">
          <div className="flex flex-wrap items-center gap-2 border-b p-3">
            <Input
              placeholder="Search serial or label"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className="w-64"
              aria-label="Search devices"
            />
            <Select value={tenantFilter} onValueChange={(value) => setTenantFilter(value ?? "all")}>
              <SelectTrigger className="w-48" aria-label="Tenant">
                <SelectValue>
                  {(value: string) =>
                    value === "all" ? "All tenants" : (tenants?.find((tenant) => tenant.id === value)?.name ?? "Tenant")
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All tenants</SelectItem>
                {(tenants ?? []).map((tenant) => (
                  <SelectItem key={tenant.id} value={tenant.id}>
                    {tenant.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={(value) => setStatusFilter((value ?? "all") as DeviceHealth | "all")}>
              <SelectTrigger className="w-40" aria-label="Status">
                <SelectValue>
                  {(value: DeviceHealth | "all") => STATUS_FILTERS.find((filter) => filter.value === value)?.label ?? value}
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

          {devices === null && !devicesError && <LoadingState className="p-4" />}

          {devicesError && <ErrorState message={devicesError} onRetry={loadDevices} className="m-4" />}

          {devices !== null && !devicesError && devices.items.length === 0 && isFiltered && (
            <p className="p-8 text-center text-sm text-muted-foreground">No devices match your filters.</p>
          )}

          {devices !== null && !devicesError && devices.items.length === 0 && !isFiltered && (
            <EmptyState
              icon={Fingerprint}
              title="No devices registered"
              description="Register a serial number to let a biometric device push punches for a tenant."
              action={{ label: "Register device", onClick: () => setDialog({ device: null }) }}
              className="m-4"
            />
          )}

          {devices !== null && !devicesError && devices.items.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Serial number</TableHead>
                  <TableHead>Label</TableHead>
                  <TableHead>Model</TableHead>
                  <TableHead>Tenant</TableHead>
                  <TableHead>Last seen</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {devices.items.map((device) => (
                  <TableRow key={device.id}>
                    <TableCell className="font-mono">{device.serialNumber}</TableCell>
                    <TableCell>{device.label ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell>{device.model ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell>{device.tenant?.name ?? <span className="text-muted-foreground">Unassigned</span>}</TableCell>
                    <TableCell title={device.lastSeenAt ? formatDateTime(device.lastSeenAt) : undefined}>
                      {formatLastSeen(device.lastSeenAt, now)}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1">
                        {device.lastSeenAt === null ? (
                          // Never contacted us: not a fault, so neutral rather than a red "Offline".
                          // The status filter still counts it as offline (see deriveDeviceHealth).
                          <Badge variant="secondary">Waiting for first contact</Badge>
                        ) : (
                          <StatusBadge status={device.health} label={HEALTH_LABELS[device.health]} />
                        )}
                        {device.status === "inactive" && <StatusBadge status="inactive" label="Inactive" />}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Edit ${device.serialNumber}`}
                        onClick={() => setDialog({ device })}
                      >
                        <Pencil />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </TabsContent>

        <TabsContent value="unknown" className="rounded-xl border">
          <div className="flex gap-2 border-b bg-warning-soft p-3 text-sm text-warning">
            <ShieldAlert className="mt-0.5 size-4 shrink-0" />
            <p>
              These serials contacted <span className="font-mono">/iclock</span> but are not registered, so their data was
              rejected. Serial numbers are not secret — only register a device you have verified with the client.
            </p>
          </div>

          {unknown === null && !unknownError && <LoadingState className="p-4" />}

          {unknownError && <ErrorState message={unknownError} onRetry={loadUnknown} className="m-4" />}

          {unknown !== null && !unknownError && unknown.length === 0 && (
            <EmptyState
              icon={ShieldAlert}
              title="No unknown devices"
              description="Plug in a device and point it at the server URL — if its serial isn't registered, it shows up here."
              className="m-4"
            />
          )}

          {unknown !== null && !unknownError && unknown.length > 0 && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Serial number</TableHead>
                  <TableHead>Last IP</TableHead>
                  <TableHead className="text-right">Hits</TableHead>
                  <TableHead>First seen</TableHead>
                  <TableHead>Last seen</TableHead>
                  <TableHead className="w-40" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {unknown.map((item) => (
                  <TableRow key={item.serialNumber}>
                    <TableCell className="font-mono">{item.serialNumber}</TableCell>
                    <TableCell className="font-mono">{item.lastIp ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    <TableCell className="text-right tabular-nums">{item.hitCount.toLocaleString("en-IN")}</TableCell>
                    <TableCell>{formatDateTime(item.firstSeenAt)}</TableCell>
                    <TableCell title={formatDateTime(item.lastSeenAt)}>{formatLastSeen(item.lastSeenAt, now)}</TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setDialog({ device: null, initialSerial: item.serialNumber })}
                      >
                        Register this device
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </TabsContent>
      </Tabs>

      {dialog && (
        <DeviceDialog
          // Remount per target so a dialog for one device never shows another's leftover text.
          key={dialog.device?.id ?? dialog.initialSerial ?? "register"}
          device={dialog.device}
          initialSerial={dialog.initialSerial}
          tenants={tenants}
          onClose={() => setDialog(null)}
          onSaved={handleSaved}
        />
      )}
    </div>
  );
}

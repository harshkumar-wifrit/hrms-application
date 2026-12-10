"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Clock, MoreHorizontal, Plus, Repeat } from "lucide-react";
import { formatMinutes, type ShiftKind } from "@hrms/shared";
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useApiResource } from "@/app/(dashboard)/settings/use-api-resource";
import { apiClient } from "@/lib/api-client";
import { dayLabel, timingLabel, type BranchZone, type DefaultItem, type RotationItem, type ShiftItem, type ShiftVersion } from "../shift-types";
import { messageOf } from "./holiday-types";
import { CorrectDefaultDialog, DefaultDialog, RemoveDefaultDialog, RotationDialog, TimezoneDialog, plusDays } from "./shift-dialogs";
import { ShiftFormDialog } from "./shift-form-dialog";

type Zones = { tenantTimezone: string; today: string; items: BranchZone[] };

const shortDate = (iso: string) => dayLabel(iso, { day: "numeric", month: "short", year: "numeric" });

/** A short line above a tab's table: what it is for, and its main action. */
function TabHeader({ description, action }: { description: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground">{description}</p>
      {action}
    </div>
  );
}

/** Shows a request failure in place of a table: a forbidden answer reads as "not allowed", anything else offers a retry. */
function Failed({ failure, onRetry }: { failure: { kind: string; message?: string }; onRetry: () => void }) {
  if (failure.kind === "forbidden") return <ForbiddenState />;
  return <ErrorState message={failure.message ?? "Something went wrong."} onRetry={onRetry} />;
}

/* ───────────────────────────── Shifts ───────────────────────────── */

/** The Shifts tab: a searchable, filterable list. Each row's menu holds the actions for that shift. */
export function ShiftsTab() {
  const shifts = useApiResource<{ items: ShiftItem[] }>("/api/shifts");
  const zones = useApiResource<Zones>("/api/shifts/branch-timezones");

  if (shifts.failure) return <Failed failure={shifts.failure} onRetry={shifts.reload} />;
  if (zones.failure) return <Failed failure={zones.failure} onRetry={zones.reload} />;
  if (!shifts.data || !zones.data) return <LoadingState />;

  return <ShiftList items={shifts.data.items} today={zones.data.today} reload={shifts.reload} />;
}

function ShiftList({ items, today, reload }: { items: ShiftItem[]; today: string; reload: () => void }) {
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | ShiftKind>("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "inactive">("all");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<ShiftItem | null>(null);
  const [history, setHistory] = useState<ShiftItem | null>(null);
  const [details, setDetails] = useState<ShiftItem | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter(
      (shift) =>
        (typeFilter === "all" || shift.kind === typeFilter) &&
        (statusFilter === "all" || shift.status === statusFilter) &&
        (needle === "" || shift.name.toLowerCase().includes(needle) || shift.code.toLowerCase().includes(needle)),
    );
  }, [items, query, typeFilter, statusFilter]);

  const toggle = async (shift: ShiftItem) => {
    setBusyId(shift.id);
    try {
      const status = shift.status === "active" ? "inactive" : "active";
      await apiClient(`/api/shifts/${shift.id}/status`, { method: "POST", body: { status } });
      toast.success(`${shift.name} ${status === "active" ? "activated" : "deactivated"}`);
      reload();
    } catch (err) {
      toast.error(messageOf(err));
    } finally {
      setBusyId(null);
    }
  };

  if (items.length === 0) {
    return (
      <>
        <EmptyState icon={Clock} title="No shifts yet" description="Create your first shift. Nobody has a schedule until a shift is assigned or set as a default." action={{ label: "New shift", onClick: () => setCreating(true) }} />
        {creating && <ShiftFormDialog today={today} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }} />}
      </>
    );
  }

  return (
    <section className="flex flex-col gap-4" aria-label="Shifts">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or code" aria-label="Search shifts" className="w-full sm:w-64" />
          <select aria-label="Filter by shift type" className="h-9 rounded-md border bg-background px-3 text-sm" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as "all" | ShiftKind)}>
            <option value="all">All types</option>
            <option value="fixed">Fixed hours</option>
            <option value="flexible">Flexible hours</option>
          </select>
          <select aria-label="Filter by status" className="h-9 rounded-md border bg-background px-3 text-sm" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as "all" | "active" | "inactive")}>
            <option value="all">All statuses</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </div>
        <Button onClick={() => setCreating(true)}>
          <Plus /> New shift
        </Button>
      </div>

      {visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">No shifts match these filters.</p>
      ) : (
        <Card className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Shift name</TableHead>
                <TableHead>Code</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Timing</TableHead>
                <TableHead>Working hours</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((shift) => (
                <TableRow key={shift.id}>
                  <TableCell className="font-medium">{shift.name}</TableCell>
                  <TableCell className="text-muted-foreground">{shift.code}</TableCell>
                  <TableCell>{shift.kind === "flexible" ? "Flexible" : "Fixed"}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-2">
                      <span>{shift.current ? timingLabel(shift.current) : "—"}</span>
                      {shift.current?.crossesMidnight && <Badge variant="secondary">Overnight</Badge>}
                    </div>
                    {shift.upcoming && (
                      <div className="text-xs text-muted-foreground">
                        Changes to {timingLabel(shift.upcoming)} from {shortDate(shift.upcoming.effectiveFrom)}
                      </div>
                    )}
                  </TableCell>
                  <TableCell>{shift.current ? formatMinutes(shift.current.hours.netWorkingMinutes) : "—"}</TableCell>
                  <TableCell>
                    <Badge variant={shift.status === "active" ? "default" : "secondary"}>{shift.status === "active" ? "Active" : "Inactive"}</Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for ${shift.name}`} />}>
                        <MoreHorizontal />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => setDetails(shift)}>View details</DropdownMenuItem>
                        <DropdownMenuItem disabled={shift.status !== "active"} onClick={() => setEditing(shift)}>
                          Edit shift
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => setHistory(shift)}>View history</DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem disabled={busyId === shift.id} onClick={() => void toggle(shift)}>
                          {shift.status === "active" ? "Deactivate" : "Activate"}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}

      {creating && <ShiftFormDialog today={today} onClose={() => setCreating(false)} onSaved={() => { setCreating(false); reload(); }} />}
      {editing && <ShiftFormDialog shift={editing} today={today} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {history && <HistoryDialog shift={history} onClose={() => setHistory(null)} />}
      {details && <DetailsDialog shift={details} onClose={() => setDetails(null)} />}
    </section>
  );
}

function DetailsDialog({ shift, onClose }: { shift: ShiftItem; onClose: () => void }) {
  const version = shift.current;
  const rules: [string, number | null][] = version
    ? [
        ["Late arrival grace", version.graceInMinutes],
        ["Early departure grace", version.graceOutMinutes],
        ["Minimum half-day hours", version.halfDayMinutes],
        ["Minimum full-day hours", version.fullDayMinutes],
        ["Early Clock In (before shift start)", version.earlyClockInMinutes ?? null],
        ["Automatic Clock Out (after shift end)", version.autoClockOutMinutes ?? null],
      ]
    : [];
  const set = rules.filter(([, value]) => value !== null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{shift.name}</DialogTitle>
          <DialogDescription>
            {shift.code} · {shift.kind === "flexible" ? "Flexible hours" : "Fixed hours"} · {shift.status === "active" ? "Active" : "Inactive"}
          </DialogDescription>
        </DialogHeader>
        {version ? (
          <dl className="grid gap-x-4 gap-y-3 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-muted-foreground">{shift.kind === "flexible" ? "Window" : "Timing"}</dt>
              <dd className="font-medium">
                {timingLabel(version)} {version.crossesMidnight && <Badge variant="secondary" className="ml-1">Overnight</Badge>}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Working hours</dt>
              <dd className="font-medium">{formatMinutes(version.hours.netWorkingMinutes)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Break</dt>
              <dd>
                {formatMinutes(version.scheduledBreakMinutes)} · {version.breakPaid ? "Paid" : "Unpaid"}
              </dd>
            </div>
            {version.requiredMinutes !== null && (
              <div>
                <dt className="text-muted-foreground">Required hours</dt>
                <dd>{formatMinutes(version.requiredMinutes)}</dd>
              </div>
            )}
            <div>
              <dt className="text-muted-foreground">In force from</dt>
              <dd>{shortDate(version.effectiveFrom)}</dd>
            </div>
            {shift.upcoming && (
              <div className="sm:col-span-2">
                <dt className="text-muted-foreground">Next change</dt>
                <dd>
                  {timingLabel(shift.upcoming)} from {shortDate(shift.upcoming.effectiveFrom)}
                </dd>
              </div>
            )}
            {set.length > 0 && (
              <div className="sm:col-span-2">
                <dt className="text-muted-foreground">Advanced attendance rules</dt>
                <dd>{set.map(([label, value]) => `${label}: ${formatMinutes(value ?? 0)}`).join(" · ")}</dd>
              </div>
            )}
          </dl>
        ) : (
          <p className="text-sm text-muted-foreground">This shift has no timing in force yet.</p>
        )}
        <p className="text-sm text-muted-foreground">
          Used by {shift.usage.assignments} {shift.usage.assignments === 1 ? "person" : "people"}, as a default in {shift.usage.defaults}{" "}
          {shift.usage.defaults === 1 ? "place" : "places"}, and in {shift.usage.rosterOverrides} one-day{" "}
          {shift.usage.rosterOverrides === 1 ? "change" : "changes"}.
        </p>
      </DialogContent>
    </Dialog>
  );
}

function HistoryDialog({ shift, onClose }: { shift: ShiftItem; onClose: () => void }) {
  const versions = useApiResource<{ items: ShiftVersion[] }>(`/api/shifts/${shift.id}/history`);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>History of {shift.name}</DialogTitle>
          <DialogDescription>Newest first. Each period applies to the days in its date range.</DialogDescription>
        </DialogHeader>
        {versions.failure && <ErrorState message={versions.failure.kind === "error" ? versions.failure.message : "Not allowed"} onRetry={versions.reload} />}
        {!versions.data && !versions.failure && <LoadingState />}
        {versions.data && (
          <ul className="grid gap-2">
            {versions.data.items.map((version) => (
              <li key={version.id} className="rounded-md border p-3 text-sm">
                <div className="font-medium">
                  {shortDate(version.effectiveFrom)} – {version.effectiveTo ? shortDate(version.effectiveTo) : "ongoing"}
                </div>
                <div className="text-muted-foreground">
                  {timingLabel(version)} · break {formatMinutes(version.scheduledBreakMinutes)} {version.breakPaid ? "(paid)" : "(unpaid)"} · working {formatMinutes(version.hours.netWorkingMinutes)}
                </div>
                {version.changeReason && <div className="text-muted-foreground">Reason: {version.changeReason}</div>}
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ───────────────────────────── Rotations ───────────────────────────── */

/** The Rotations tab: repeating cycles of shifts and days off. A draft can be edited, then published. */
export function RotationsTab() {
  const shifts = useApiResource<{ items: ShiftItem[] }>("/api/shifts");
  const zones = useApiResource<Zones>("/api/shifts/branch-timezones");
  if (shifts.failure) return <Failed failure={shifts.failure} onRetry={shifts.reload} />;
  if (zones.failure) return <Failed failure={zones.failure} onRetry={zones.reload} />;
  if (!shifts.data || !zones.data) return <LoadingState />;
  return <Rotations shifts={shifts.data.items} today={zones.data.today} />;
}

function Rotations({ shifts, today }: { shifts: ShiftItem[]; today: string }) {
  const list = useApiResource<{ items: RotationItem[] }>("/api/shifts/rotations");
  const [editing, setEditing] = useState<RotationItem | "new" | null>(null);

  const act = async (action: () => Promise<unknown>, done: string) => {
    try {
      await action();
      toast.success(done);
      list.reload();
    } catch (err) {
      toast.error(messageOf(err));
    }
  };

  return (
    <section className="flex flex-col gap-4" aria-label="Rotations">
      <TabHeader
        description="A repeating cycle of shifts and days off. A published rotation cannot be changed; create a new one instead."
        action={
          <Button variant="outline" onClick={() => setEditing("new")} disabled={!shifts.some((shift) => shift.status === "active")}>
            <Repeat /> New rotation
          </Button>
        }
      />
      {list.failure && <ErrorState message={list.failure.kind === "error" ? list.failure.message : "Not allowed"} onRetry={list.reload} />}
      {!list.data && !list.failure && <LoadingState />}
      {list.data && list.data.items.length === 0 && <p className="text-sm text-muted-foreground">No rotations yet.</p>}
      {list.data && list.data.items.length > 0 && (
        <Card className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Rotation</TableHead>
                <TableHead>Cycle</TableHead>
                <TableHead>Cycle starts</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.items.map((rotation) => (
                <TableRow key={rotation.id}>
                  <TableCell>
                    <div className="font-medium">{rotation.name}</div>
                    <div className="text-xs text-muted-foreground">{rotation.steps.map((step) => `${step.days} × ${step.shiftName ?? "Off"}`).join(", ")}</div>
                  </TableCell>
                  <TableCell>{rotation.cycleDays} days</TableCell>
                  <TableCell>{shortDate(rotation.anchorDate)}</TableCell>
                  <TableCell>
                    <Badge variant={rotation.status === "published" ? "default" : "outline"}>{rotation.status === "published" ? "Published" : "Draft"}</Badge>
                  </TableCell>
                  <TableCell>
                    {rotation.status === "draft" && (
                      <div className="flex flex-wrap justify-end gap-1">
                        <Button variant="outline" size="sm" onClick={() => setEditing(rotation)}>
                          Edit
                        </Button>
                        <Button size="sm" onClick={() => void act(() => apiClient(`/api/shifts/rotations/${rotation.id}/publish`, { method: "POST" }), `${rotation.name} published`)}>
                          Publish
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => void act(() => apiClient(`/api/shifts/rotations/${rotation.id}`, { method: "DELETE" }), "Draft deleted")}>
                          Delete
                        </Button>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      {editing && (
        <RotationDialog
          rotation={editing === "new" ? undefined : editing}
          shifts={shifts}
          today={today}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      )}
    </section>
  );
}

/* ───────────────────────────── Settings ───────────────────────────── */

/** The Settings tab: the default shift, its history, and each branch's timezone. */
export function ShiftSettingsTab() {
  const shifts = useApiResource<{ items: ShiftItem[] }>("/api/shifts");
  const zones = useApiResource<Zones>("/api/shifts/branch-timezones");
  if (shifts.failure) return <Failed failure={shifts.failure} onRetry={shifts.reload} />;
  if (zones.failure) return <Failed failure={zones.failure} onRetry={zones.reload} />;
  if (!shifts.data || !zones.data) return <LoadingState />;

  return (
    <div className="flex flex-col gap-8">
      <Defaults shifts={shifts.data.items} branches={zones.data.items} today={zones.data.today} />
      <Timezones data={zones.data} reload={zones.reload} />
    </div>
  );
}

const HISTORY_LABELS: Record<string, string> = {
  "shift.default.set": "Default set",
  "shift.default.corrected": "Shift corrected",
  "shift.default.removed": "Removed from a date",
  "shift.default.cancelled": "Scheduled change cancelled",
};

function Defaults({ shifts, branches, today }: { shifts: ShiftItem[]; branches: BranchZone[]; today: string }) {
  const list = useApiResource<{ items: DefaultItem[] }>("/api/shifts/defaults");
  const [setting, setSetting] = useState(false);
  const [correcting, setCorrecting] = useState<DefaultItem | null>(null);
  const [removing, setRemoving] = useState<DefaultItem | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const hasDefault = list.data?.items.some((item) => item.current) ?? false;
  const reload = () => list.reload();

  return (
    <section className="flex flex-col gap-4" aria-labelledby="defaults-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="defaults-heading" className="text-lg font-semibold">
            Default shift
          </h2>
          <p className="text-sm text-muted-foreground">Used for people with no assignment: the branch default, otherwise the company default. Changes apply from the date you choose.</p>
        </div>
        <Button variant="outline" onClick={() => setSetting(true)} disabled={!shifts.some((shift) => shift.status === "active")}>
          {hasDefault ? "Change default" : "Set default"}
        </Button>
      </div>
      {list.failure && <ErrorState message={list.failure.kind === "error" ? list.failure.message : "Not allowed"} onRetry={list.reload} />}
      {!list.data && !list.failure && <LoadingState />}
      {list.data && list.data.items.length === 0 && <p className="text-sm text-muted-foreground">No default shift yet. People with no assignment show as “no schedule” until one is set.</p>}
      {list.data && list.data.items.length > 0 && (
        <Card className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Applies to</TableHead>
                <TableHead>Shift</TableHead>
                <TableHead>From</TableHead>
                <TableHead>To</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.items.map((item) => {
                const ended = item.effectiveTo !== null;
                const notStarted = item.effectiveFrom > plusDays(today, 2);
                return (
                  <TableRow key={item.id}>
                    <TableCell>
                      {item.branchName ?? "Whole company"} {item.current && <Badge className="ml-1">In force</Badge>}
                    </TableCell>
                    <TableCell>
                      {item.shiftName} <span className="text-muted-foreground">({item.shiftCode})</span>
                    </TableCell>
                    <TableCell>{shortDate(item.effectiveFrom)}</TableCell>
                    <TableCell>{item.effectiveTo ? shortDate(item.effectiveTo) : "—"}</TableCell>
                    <TableCell>
                      {!ended && (
                        <div className="flex flex-wrap justify-end gap-2">
                          {notStarted && (
                            <Button variant="ghost" size="sm" onClick={() => setCorrecting(item)} aria-label={`Change shift of default from ${shortDate(item.effectiveFrom)}`}>
                              Change shift
                            </Button>
                          )}
                          <Button variant="ghost" size="sm" onClick={() => setRemoving(item)} aria-label={`Remove default from ${shortDate(item.effectiveFrom)}`}>
                            Remove
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}
      <div>
        <Button variant="ghost" size="sm" onClick={() => setShowHistory((open) => !open)} aria-expanded={showHistory} aria-controls="default-history">
          {showHistory ? "Hide history" : "Show history"}
        </Button>
      </div>
      {showHistory && <DefaultHistory />}
      {setting && <DefaultDialog shifts={shifts} branches={branches} today={today} onClose={() => setSetting(false)} onSaved={() => { setSetting(false); reload(); }} />}
      {correcting && <CorrectDefaultDialog item={correcting} shifts={shifts} onClose={() => setCorrecting(null)} onSaved={() => { setCorrecting(null); reload(); }} />}
      {removing && <RemoveDefaultDialog item={removing} today={today} onClose={() => setRemoving(null)} onSaved={() => { setRemoving(null); reload(); }} />}
    </section>
  );
}

/** Every change to default shifts, newest first. Loaded only when opened. */
function DefaultHistory() {
  const history = useApiResource<{ items: { id: string; action: string; at: string; diff: Record<string, { from: unknown; to: unknown }> | null }[] }>("/api/shifts/defaults/history");
  return (
    <section id="default-history" aria-label="Default shift history" className="flex flex-col gap-2">
      {!history.data && !history.failure && <LoadingState />}
      {history.failure && <ErrorState message={history.failure.kind === "error" ? history.failure.message : "Not allowed"} onRetry={history.reload} />}
      {history.data && history.data.items.length === 0 && <p className="text-sm text-muted-foreground">No changes yet.</p>}
      {history.data && history.data.items.length > 0 && (
        <ul className="flex flex-col divide-y rounded-md border bg-card text-sm">
          {history.data.items.map((item) => (
            <li key={item.id} className="flex flex-wrap justify-between gap-2 px-4 py-2">
              <span>{HISTORY_LABELS[item.action] ?? item.action}</span>
              <span className="text-muted-foreground">{shortDate(item.at.slice(0, 10))}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Timezones({ data, reload }: { data: Zones; reload: () => void }) {
  const [editing, setEditing] = useState<BranchZone | null>(null);
  return (
    <section className="flex flex-col gap-4" aria-labelledby="zones-heading">
      <div>
        <h2 id="zones-heading" className="text-lg font-semibold">
          Branch timezones
        </h2>
        <p className="text-sm text-muted-foreground">
          Attendance and shift times use the branch timezone. A branch without one uses the company timezone ({data.tenantTimezone}).
        </p>
      </div>
      {data.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No branches yet.</p>
      ) : (
        <Card className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Branch</TableHead>
                <TableHead>Timezone today</TableHead>
                <TableHead>Scheduled change</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.map((branch) => {
                const upcoming = branch.timezoneFrom && branch.timezoneFrom > data.today;
                return (
                  <TableRow key={branch.id}>
                    <TableCell>
                      <div className="font-medium">{branch.name}</div>
                      <div className="text-xs text-muted-foreground">{branch.legalEntityName}</div>
                    </TableCell>
                    <TableCell>{branch.today ?? `Company (${data.tenantTimezone})`}</TableCell>
                    <TableCell>{upcoming ? `${branch.timezone ?? "Company timezone"} from ${shortDate(branch.timezoneFrom!)}` : "—"}</TableCell>
                    <TableCell className="text-right">
                      <Button variant="outline" size="sm" onClick={() => setEditing(branch)} aria-label={`Change timezone of ${branch.name}`}>
                        Change
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
      )}
      {editing && <TimezoneDialog branch={editing} tenantTimezone={data.tenantTimezone} today={data.today} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </section>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, Clock3, RefreshCw, UserCheck, UserX, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { apiClient } from "@/lib/api-client";
import { flagLabel } from "@/lib/attendance-flag-labels";
import { dateLabel, dayFlagLabel, durationLabel, firstOfMonthIn, shiftDate, statusLabel, statusTone, timeLabel, todayIn, instantDateLabel, DAY_STATUSES } from "@/lib/attendance-ui";
import { DetailRow, DialogSection, EmployeeCell, EmptyState, LoadError, StatusBadge, SummaryCard, TableSkeleton, fieldLabelClass, selectClass } from "@/components/attendance/attendance-ui";
import { cn } from "cn";
import { AttendanceExceptionsList } from "./exceptions-list";
import { LiveAttendance } from "./live-attendance";
import { AttendanceMatrix, type RegisterDay } from "./register-matrix";
import { EMPTY_FILTERS, RegisterToolbar, activeFilterLabels, type FilterOptions, type RegisterFilters } from "./register-filters";
import type { EmployeeChoice } from "@/components/attendance/employee-choice-combobox";

type Result = { items: RegisterDay[]; total: number; page: number; timezone?: string; summary?: { employeeDays: number; present: number; late: number; missingPunch: number; absent: number } };
type Punch = { id: string; at: string; direction: string; source: string; flags: string[]; distanceBand: string | null; reviewed: boolean;
  location?: { latitude: number; longitude: number; accuracyMeters: number } };
type View = "live" | "matrix" | "daily" | "exceptions";
const PAGE_SIZE = 100;
const VIEW_LABELS: Record<View, string> = { live: "Live Attendance", matrix: "Monthly Register", daily: "Daily Attendance", exceptions: "Attendance Exceptions" };

const clock = (instant: string | null, zone: string) => instant ? timeLabel(instant, zone) : "—";
// Wall-clock value for a datetime-local input, in the branch's zone.
const wallTime = (instant: string, zone: string) => { const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone,
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(instant));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`; };

export function AttendanceRegisterPage({ canCorrect, canOverride, timezone = "UTC", initial = {} }: { canCorrect: boolean; canOverride: boolean;
  timezone?: string; initial?: { view?: View; employeeId?: string; from?: string; to?: string } }) {
  const [view, setView] = useState<View>(initial.view ?? "matrix");
  const [from, setFrom] = useState(() => initial.from ?? firstOfMonthIn(timezone));
  const [to, setTo] = useState(() => initial.to ?? todayIn(timezone));
  const [dailyDate, setDailyDate] = useState(() => initial.from ?? todayIn(timezone));
  const [filters, setFilters] = useState<RegisterFilters>(() => ({ ...EMPTY_FILTERS, employeeId: initial.employeeId ?? "" }));
  // The picked employee, kept so its name survives a reload of the choices. The filter itself is `filters.employeeId`.
  const [employee, setEmployee] = useState<EmployeeChoice | null>(null); const [filtersOpen, setFiltersOpen] = useState(false);
  const initialEmployeeId = initial.employeeId ?? "";
  const [page, setPage] = useState(1);
  const [options, setOptions] = useState<FilterOptions | null>(null); const [optionsError, setOptionsError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null); const [loading, setLoading] = useState(false); const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<RegisterDay | null>(null);
  const [punches, setPunches] = useState<Punch[] | null>(null); const [reason, setReason] = useState(""); const [correctionStatus, setCorrectionStatus] = useState("present");
  const [firstInAt, setFirstInAt] = useState(""); const [lastOutAt, setLastOutAt] = useState("");
  const [branchZone, setBranchZone] = useState<string | null>(null); const [selectedLocked, setSelectedLocked] = useState(false);
  const [payableFraction, setPayableFraction] = useState("1");
  const [detailError, setDetailError] = useState<string | null>(null); const [busy, setBusy] = useState(false);

  // The daily tab sends one date as both From and To; the other tabs send their own range.
  const range = view === "daily" ? { from: dailyDate, to: dailyDate } : { from, to };
  const tableView = view === "matrix" || view === "daily";
  const scope = { status: tableView, flag: tableView };
  // The chosen employee, or the options' copy of it when the page opened on a linked employee (no pick yet).
  const employeeValue = employee?.id === filters.employeeId ? employee : (options?.employees.find((item) => item.id === filters.employeeId) ?? null);
  const chipCount = activeFilterLabels(filters, options, scope, employeeValue).length;

  const load = useCallback(async () => {
    if (!tableView) return;
    const params = new URLSearchParams({ from: range.from, to: range.to, page: String(page) });
    for (const [key, value] of Object.entries({ employeeId: filters.employeeId, status: filters.status, legalEntityId: filters.legalEntityId,
      branchId: filters.branchId, departmentId: filters.departmentId, flag: filters.flag })) if (value) params.set(key, value);
    setLoading(true);
    try { setError(null); setResult(await apiClient<Result>(`/api/attendance/days?${params}`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Attendance could not be loaded."); }
    finally { setLoading(false); }
  }, [range.from, range.to, tableView, page, filters]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  // Organization choices, plus the linked employee (if the page opened on one) so its chip can be named.
  useEffect(() => { if (view === "live") return; const query = new URLSearchParams({ from: range.from, to: range.to });
    if (initialEmployeeId) query.set("employeeId", initialEmployeeId);
    apiClient<FilterOptions>(`/api/attendance/filter-options?${query}`).then((value) => { setOptions(value); setOptionsError(null); })
      .catch((cause: unknown) => { setOptions(null); setOptionsError(cause instanceof Error ? cause.message : "Filter choices could not be loaded."); }); },
  [range.from, range.to, view, initialEmployeeId]);

  const changeView = (next: View) => { setView(next); setPage(1); setFiltersOpen(false); };
  const changeFilters = (next: RegisterFilters) => { setFilters(next); setPage(1); };
  const pickEmployee = (choice: EmployeeChoice | null) => { setEmployee(choice); changeFilters({ ...filters, employeeId: choice?.id ?? "" }); };

  const open = async (day: RegisterDay) => { setSelected(day); setCorrectionStatus(day.status); setPunches(null); setBranchZone(null); setSelectedLocked(false);
    setPayableFraction(["absent", "missing_punch"].includes(day.status) ? "0" : day.status === "half_day" ? "0.5" : "1");
    setFirstInAt(""); setLastOutAt(""); setReason(""); setDetailError(null);
    try { const detail = await apiClient<{ punches: Punch[]; zone: string; locked: boolean }>(`/api/attendance/days/${day.id}`);
      setPunches(detail.punches); setBranchZone(detail.zone); setSelectedLocked(detail.locked);
      setFirstInAt(day.firstInAt ? wallTime(day.firstInAt, detail.zone) : "");
      setLastOutAt(day.lastOutAt ? wallTime(day.lastOutAt, detail.zone) : ""); }
    catch (cause) { setDetailError(cause instanceof Error ? cause.message : "Punches could not be loaded."); } };
  const close = () => { setSelected(null); setReason(""); };
  const save = async (unpin = false) => { if (!selected || !reason.trim()) return; setBusy(true); setDetailError(null);
    try { await apiClient(`/api/attendance/days/${selected.id}${unpin ? "/unpin" : ""}`, { method: unpin ? "POST" : "PATCH",
      body: unpin ? { reason } : { status: correctionStatus, reason,
        firstInLocal: firstInAt || null, lastOutLocal: lastOutAt || null } }); close(); await load(); }
    catch (cause) { setDetailError(cause instanceof Error ? cause.message : "The correction could not be saved."); }
    finally { setBusy(false); } };
  const override = async () => { if (!selected || !reason.trim()) return; setBusy(true); setDetailError(null);
    try { await apiClient(`/api/attendance/days/${selected.id}/override`, { method: "POST", body: {
      status: correctionStatus, payableFraction: Number(payableFraction), reason,
      firstInLocal: firstInAt || null,
      lastOutLocal: lastOutAt || null,
    } }); close(); await load(); }
    catch (cause) { setDetailError(cause instanceof Error ? cause.message : "The locked-day override could not be saved."); }
    finally { setBusy(false); } };

  const zone = result?.timezone ?? timezone;
  const dateFields = view === "daily"
    ? <div className="flex items-end gap-2">
        <label className="space-y-1 text-xs font-medium text-muted-foreground">Date
          <Input type="date" value={dailyDate} onChange={(event) => { if (event.target.value) { setDailyDate(event.target.value); setPage(1); } }} className="h-9 w-40" /></label>
        <Button variant="outline" size="icon" aria-label="Previous day" onClick={() => { setDailyDate(shiftDate(dailyDate, -1)); setPage(1); }}><ChevronLeft aria-hidden="true" /></Button>
        <Button variant="outline" size="icon" aria-label="Next day" onClick={() => { setDailyDate(shiftDate(dailyDate, 1)); setPage(1); }}><ChevronRight aria-hidden="true" /></Button>
        <Button variant="outline" onClick={() => { setDailyDate(todayIn(timezone)); setPage(1); }}>Today</Button>
      </div>
    : view === "matrix" || view === "exceptions"
      ? <>
          <label className="space-y-1 text-xs font-medium text-muted-foreground">From
            <Input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} className="h-9 w-40" /></label>
          <label className="space-y-1 text-xs font-medium text-muted-foreground">To
            <Input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} className="h-9 w-40" /></label>
        </>
      : null;

  const summaryCards = result?.summary ? [
    { label: "Employee-days", value: result.summary.employeeDays, icon: <Users className="size-4" aria-hidden="true" />, tone: "neutral" as const },
    { label: "Present", value: result.summary.present, icon: <UserCheck className="size-4" aria-hidden="true" />, tone: "success" as const },
    { label: "Late", value: result.summary.late, icon: <Clock3 className="size-4" aria-hidden="true" />, tone: "warning" as const },
    { label: "Missing punch", value: result.summary.missingPunch, icon: <AlertTriangle className="size-4" aria-hidden="true" />, tone: "danger" as const },
    { label: "Absent", value: result.summary.absent, icon: <UserX className="size-4" aria-hidden="true" />, tone: "danger" as const },
  ] : [];
  const start = result && result.total > 0 ? (page - 1) * PAGE_SIZE + 1 : 0;
  const end = result ? Math.min(page * PAGE_SIZE, result.total) : 0;
  const emptyTitle = chipCount > 0 ? "No employees match the selected filters." : "No processed attendance is available for the selected dates.";
  const emptyText = chipCount > 0 ? "Clear the filters to see every processed record in this range." : "Attendance appears here once the days in this range have been processed.";

  return <div className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><h1 className="text-2xl font-semibold tracking-tight">Attendance register</h1>
        <p className="text-sm text-muted-foreground">Live (provisional) attendance, processed daily records, exceptions and corrections.</p></div>
      {tableView && <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="transition-colors">
        <RefreshCw aria-hidden="true" className={cn(loading && "animate-spin")} />Refresh</Button>}
    </div>

    <Tabs value={view} onValueChange={(next) => changeView(String(next) as View)}>
      <div className="overflow-x-auto"><TabsList variant="line" aria-label="Attendance views">
        {(["live", "matrix", "daily", "exceptions"] as const).map((candidate) => <TabsTrigger key={candidate} value={candidate}>{VIEW_LABELS[candidate]}</TabsTrigger>)}
      </TabsList></div>
    </Tabs>

    {view !== "live" && <RegisterToolbar dateFields={dateFields} filters={filters} onFilters={changeFilters}
      options={options} optionsError={optionsError} scope={scope} open={filtersOpen} onOpenChange={setFiltersOpen}
      range={range} employee={employeeValue} onEmployee={pickEmployee} />}

    {view === "live" && <LiveAttendance />}

    {view === "exceptions" && <AttendanceExceptionsList from={from} to={to} employeeId={filters.employeeId} legalEntityId={filters.legalEntityId}
      branchId={filters.branchId} departmentId={filters.departmentId} />}

    {tableView && <div className="space-y-3">
      {error && <LoadError message={`Attendance could not be loaded. ${error}`} onRetry={() => void load()} />}
      {!error && !result && <TableSkeleton columns={view === "matrix" ? 6 : 7} />}
      {!error && result && <div className={cn("space-y-3 transition-opacity", loading && "opacity-60")} aria-busy={loading}>
        {summaryCards.length > 0 && <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">{summaryCards.map((card) => <SummaryCard key={card.label} icon={card.icon} label={card.label} value={card.value} tone={card.tone} />)}</div>}
        {result.items.length === 0 ? <EmptyState title={emptyTitle} description={emptyText} /> : <>
          {view === "matrix" ? <AttendanceMatrix days={result.items} onOpen={(day) => void open(day)} /> : <DailyTable days={result.items} zone={zone} onOpen={(day) => void open(day)} />}
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <p className="text-muted-foreground tabular-nums" aria-live="polite">Showing {start}–{end} of {result.total} {view === "matrix" ? "employee-days" : "records"}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft aria-hidden="true" />Previous</Button>
              <Button variant="outline" size="sm" disabled={page * PAGE_SIZE >= result.total} onClick={() => setPage(page + 1)}>Next<ChevronRight aria-hidden="true" /></Button>
            </div>
          </div>
        </>}
      </div>}
    </div>}

    <Dialog open={selected !== null} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        {selected && <>
          <DialogHeader>
            <DialogTitle>{selected.employeeName}</DialogTitle>
            <DialogDescription>{dateLabel(selected.date)} · {statusLabel(selected.status)}{selected.corrected ? " · corrected" : ""}</DialogDescription>
          </DialogHeader>
          {detailError && <p role="alert" className="rounded-md border border-destructive/30 bg-danger-soft p-2.5 text-sm">{detailError}</p>}
          <DialogSection title="Summary">
            <dl className="space-y-1.5">
              <DetailRow label="Status"><StatusBadge tone={statusTone(selected.status)}>{statusLabel(selected.status)}</StatusBadge></DetailRow>
              <DetailRow label="Explanation">{selected.explanation?.primary ?? "No explanation recorded."}</DetailRow>
              <DetailRow label="Clock in / out">{clock(selected.firstInAt, zone)} / {clock(selected.lastOutAt, zone)}</DetailRow>
              <DetailRow label="Net hours">{selected.netMinutes === null ? "—" : durationLabel(selected.netMinutes)}</DetailRow>
              <DetailRow label="Flags">{selected.flags.length ? selected.flags.map(dayFlagLabel).join(", ") : "None"}</DetailRow>
            </dl>
          </DialogSection>
          <DialogSection title="Raw punches">
            {punches === null && !detailError ? <p className="text-sm text-muted-foreground" role="status">Loading punches…</p> : punches?.length ? <ul className="space-y-1.5 text-sm">
              {punches.map((punch) => <li key={punch.id} className="rounded-md border bg-muted/30 p-2.5">
                <span className="font-medium capitalize">{punch.direction === "in" ? "Clock in" : punch.direction === "out" ? "Clock out" : punch.direction}</span>
                <span className="text-muted-foreground"> · {instantDateLabel(punch.at, branchZone ?? timezone)} {timeLabel(punch.at, branchZone ?? timezone)}</span>
                {punch.flags.length > 0 && <span className="block text-xs text-muted-foreground">{punch.flags.map(flagLabel).join(", ")}</span>}
                {punch.distanceBand && <span className="block text-xs text-muted-foreground">Distance: {punch.distanceBand}</span>}
                {punch.location && <span className="block text-xs text-muted-foreground">{punch.location.latitude}, {punch.location.longitude}</span>}
              </li>)}</ul> : punches ? <p className="text-sm text-muted-foreground">No punches recorded for this day.</p> : null}
          </DialogSection>
          {canCorrect && punches !== null && <DialogSection title="Correction">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className={fieldLabelClass}>Corrected status<select className={selectClass} value={correctionStatus} onChange={(event) => setCorrectionStatus(event.target.value)}>
                {DAY_STATUSES.map((value) => <option key={value} value={value}>{statusLabel(value)}</option>)}</select></label>
              <span className="hidden sm:block" aria-hidden="true" />
              <label className={fieldLabelClass}>Clock in <span className="font-normal text-muted-foreground">({branchZone ?? "branch time"})</span><Input type="datetime-local" value={firstInAt} onChange={(event) => setFirstInAt(event.target.value)} /></label>
              <label className={fieldLabelClass}>Clock out <span className="font-normal text-muted-foreground">({branchZone ?? "branch time"})</span><Input type="datetime-local" value={lastOutAt} onChange={(event) => setLastOutAt(event.target.value)} /></label>
            </div>
            <label className={fieldLabelClass}>Reason<Textarea rows={3} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
          </DialogSection>}
          {canOverride && selectedLocked && punches !== null && <DialogSection title="Locked day">
            <p className="text-sm text-muted-foreground">This day is in a locked period. An override is recorded in the audit trail.</p>
            <label className={fieldLabelClass}>Override payable fraction<Input type="number" min="0" max="1" step="0.5" value={payableFraction} onChange={(event) => setPayableFraction(event.target.value)} /></label>
          </DialogSection>}
          <DialogFooter className="flex-wrap">
            <Button variant="outline" onClick={close}>Close</Button>
            {canCorrect && punches !== null && !selectedLocked && selected.corrected && <Button variant="outline" disabled={busy || !reason.trim()} onClick={() => void save(true)}>Unpin and recalculate</Button>}
            {canCorrect && punches !== null && !selectedLocked && <Button disabled={busy || !reason.trim()} onClick={() => void save()}>Save correction</Button>}
            {canOverride && punches !== null && selectedLocked && <Button variant="outline" disabled={busy || !reason.trim() || !payableFraction} onClick={() => void override()}>Override locked day</Button>}
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  </div>;
}

function DailyTable({ days, zone, onOpen }: { days: RegisterDay[]; zone: string; onOpen: (day: RegisterDay) => void }) {
  return <div className="max-h-[65vh] overflow-auto rounded-xl border bg-card">
    <table className="w-full min-w-[720px] border-separate border-spacing-0 text-left text-sm">
      <caption className="sr-only">Daily attendance for the selected date</caption>
      <thead><tr>{["Employee", "Status", "Clock in", "Clock out", "Net hours", "Flags", ""].map((heading) => <th scope="col" key={heading} className="sticky top-0 z-10 border-b bg-muted px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{heading}</th>)}</tr></thead>
      <tbody>{days.map((day) => <tr key={day.id} className="group align-middle hover:bg-muted/40">
        <td className="border-b px-3 py-2.5"><EmployeeCell name={day.employeeName} code={day.employeeCode} /></td>
        <td className="border-b px-3 py-2.5"><StatusBadge tone={statusTone(day.status)}>{statusLabel(day.status)}</StatusBadge>{day.corrected && <span className="ml-1.5 text-xs text-muted-foreground">corrected</span>}</td>
        <td className="border-b px-3 py-2.5 tabular-nums">{clock(day.firstInAt, zone)}</td>
        <td className="border-b px-3 py-2.5 tabular-nums">{clock(day.lastOutAt, zone)}</td>
        <td className="border-b px-3 py-2.5 tabular-nums">{day.netMinutes === null ? "—" : durationLabel(day.netMinutes)}</td>
        <td className="border-b px-3 py-2.5 text-xs text-muted-foreground">{day.flags.length ? day.flags.map(dayFlagLabel).join(", ") : "—"}</td>
        <td className="border-b px-3 py-2.5 text-right"><Button variant="outline" size="sm" onClick={() => onOpen(day)} aria-label={`Open details for ${day.employeeName}`}>Details</Button></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

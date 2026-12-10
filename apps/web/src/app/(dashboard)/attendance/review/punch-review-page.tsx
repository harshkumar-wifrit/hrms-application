"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock3, Filter, ListChecks, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DetailRow, DialogSection, EmployeeCell, EmptyState, LoadError, StatusBadge, SummaryCard, TableSkeleton, fieldLabelClass, selectClass } from "@/components/attendance/attendance-ui";
import { apiClient } from "@/lib/api-client";
import { REVIEW_FLAGS, flagLabel } from "@/lib/attendance-flag-labels";
import { firstOfMonthIn, instantDateLabel, timeLabel, todayIn } from "@/lib/attendance-ui";
import { cn } from "cn";

type Review = { id: string; employeeId: string | null; employeeName: string; department: string | null; branch: string | null; legalEntity: string | null;
  punchedAt: string; direction: string; flags: string[]; distanceBand: string | null; reviewed: boolean;
  history: { id: string; reviewerUserId: string; note: string; reviewedAt: string }[];
  location?: { latitude: number; longitude: number; accuracyMeters: number } };
// `total` and `unreviewed` count every punch matching the filters (not only this page), so they are safe to show as totals.
type Result = { items: Review[]; total: number; unreviewed: number; page: number };
type FilterOptions = { employees: { id: string; name: string; code: string }[]; legalEntities: { id: string; name: string }[];
  branches: { id: string; name: string }[]; departments: { id: string; name: string }[] };
type EmployeeChoice = { id: string; name: string; code: string };
const PAGE_SIZE = 50;

const directionLabel = (direction: string) => direction === "in" ? "Clock in" : direction === "out" ? "Clock out" : direction.replaceAll("_", " ");

export function PunchReviewPage({ timezone = "UTC", initialFlag = "", initialEmployeeId = "" }: { timezone?: string; initialFlag?: string; initialEmployeeId?: string }) {
  const [from, setFrom] = useState(""); const [to, setTo] = useState(""); const [employeeId, setEmployeeId] = useState(initialEmployeeId);
  const [flag, setFlag] = useState((REVIEW_FLAGS as readonly string[]).includes(initialFlag) ? initialFlag : ""); const [status, setStatus] = useState(""); const [page, setPage] = useState(1);
  const [legalEntityId, setLegalEntityId] = useState(""); const [branchId, setBranchId] = useState("");
  const [departmentId, setDepartmentId] = useState(""); const [filtersOpen, setFiltersOpen] = useState(false);
  const [options, setOptions] = useState<FilterOptions | null>(null); const [optionsError, setOptionsError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null); const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Review | null>(null);
  const [note, setNote] = useState(""); const [busy, setBusy] = useState(false); const [dialogError, setDialogError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const params = new URLSearchParams({ page: String(page) });
    if (from) params.set("from", from); if (to) params.set("to", to); if (employeeId) params.set("employeeId", employeeId);
    if (flag) params.set("flag", flag); if (status) params.set("status", status);
    if (legalEntityId) params.set("legalEntityId", legalEntityId); if (branchId) params.set("branchId", branchId);
    if (departmentId) params.set("departmentId", departmentId);
    setLoading(true);
    try { setError(null); setResult(await apiClient<Result>(`/api/attendance/review?${params}`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Punch reviews could not be loaded."); }
    finally { setLoading(false); }
  }, [from, to, employeeId, flag, status, legalEntityId, branchId, departmentId, page]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  // Employee and organisation choices: the same master data the register uses, for the chosen (or current-month) range.
  useEffect(() => {
    const today = todayIn(timezone);
    const query = new URLSearchParams({ from: from || firstOfMonthIn(timezone), to: to || today });
    apiClient<FilterOptions>(`/api/attendance/review/filter-options?${query}`)
      .then((value) => { setOptions(value); setOptionsError(null); })
      .catch((cause: unknown) => { setOptions(null); setOptionsError(cause instanceof Error ? cause.message : "Choices could not be loaded."); });
  }, [from, to, timezone]);

  useEffect(() => {
    let active = true;
    const openLinkedPunch = () => {
      const punchId = new URLSearchParams(window.location.search).get("punchId");
      if (!punchId) { setSelected(null); setDialogError(null); return; }
      setSelected(null);
      apiClient<Review>(`/api/attendance/review/${encodeURIComponent(punchId)}`)
        .then((punch) => { if (active && new URLSearchParams(window.location.search).get("punchId") === punchId) { setSelected(punch); setDialogError(null); } })
        .catch(() => { if (active) setError("The linked punch is unavailable or outside your review scope."); });
    };
    openLinkedPunch();
    window.addEventListener("popstate", openLinkedPunch);
    return () => { active = false; window.removeEventListener("popstate", openLinkedPunch); };
  }, []);

  const employeeChoices = useMemo<EmployeeChoice[]>(() => options?.employees ?? [], [options]);
  const selectedEmployee = useMemo(() => employeeChoices.find((item) => item.id === employeeId) ?? null, [employeeChoices, employeeId]);
  const secondaryCount = [legalEntityId, branchId, departmentId].filter(Boolean).length;
  const activeChips: { label: string; clear: () => void }[] = [];
  if (from) activeChips.push({ label: `From ${instantDateLabel(`${from}T00:00:00Z`, "UTC")}`, clear: () => { setFrom(""); setPage(1); } });
  if (to) activeChips.push({ label: `To ${instantDateLabel(`${to}T00:00:00Z`, "UTC")}`, clear: () => { setTo(""); setPage(1); } });
  if (selectedEmployee) activeChips.push({ label: `Employee: ${selectedEmployee.name}`, clear: () => { setEmployeeId(""); setPage(1); } });
  if (status) activeChips.push({ label: `Status: ${status === "reviewed" ? "Reviewed" : "Pending review"}`, clear: () => { setStatus(""); setPage(1); } });
  if (flag) activeChips.push({ label: `Flag: ${flagLabel(flag)}`, clear: () => { setFlag(""); setPage(1); } });
  if (legalEntityId) activeChips.push({ label: "Legal entity", clear: () => { setLegalEntityId(""); setPage(1); } });
  if (branchId) activeChips.push({ label: "Branch", clear: () => { setBranchId(""); setPage(1); } });
  if (departmentId) activeChips.push({ label: "Department", clear: () => { setDepartmentId(""); setPage(1); } });
  const clearAll = () => { setFrom(""); setTo(""); setEmployeeId(""); setFlag(""); setStatus(""); setLegalEntityId(""); setBranchId(""); setDepartmentId(""); setPage(1); };

  const close = () => { setSelected(null); setNote(""); setDialogError(null);
    if (new URLSearchParams(window.location.search).has("punchId")) {
      const url = new URL(window.location.href); url.searchParams.delete("punchId"); window.history.pushState(null, "", url);
    }
  };
  const mark = async () => {
    if (!selected || !note.trim()) return;
    setBusy(true); setDialogError(null);
    try { await apiClient(`/api/attendance/review/${selected.id}`, { method: "POST", body: { note } }); close(); await load(); }
    catch (cause) { setDialogError(cause instanceof Error ? cause.message : "The review could not be saved."); }
    finally { setBusy(false); }
  };

  const total = result?.total ?? 0; const unreviewed = result?.unreviewed ?? 0; const reviewed = Math.max(total - unreviewed, 0);
  const start = total > 0 ? (page - 1) * PAGE_SIZE + 1 : 0; const end = Math.min(page * PAGE_SIZE, total);
  const zone = timezone;

  return <div className="space-y-4">
    <div className="min-w-0"><h1 className="text-2xl font-semibold tracking-tight">Punch review</h1>
      <p className="text-sm text-muted-foreground">Review flagged punches. Reviewing does not change attendance or pay.</p></div>

    <section aria-label="Punch review filters" className="space-y-2 rounded-xl border bg-card p-3 shadow-xs">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[repeat(5,minmax(0,1fr))_auto] lg:items-end">
        <label className="space-y-1 text-xs font-medium text-muted-foreground">From<Input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} className="h-9" /></label>
        <label className="space-y-1 text-xs font-medium text-muted-foreground">To<Input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} className="h-9" /></label>
        <div className="space-y-1 text-xs font-medium text-muted-foreground">Employee
          <Combobox items={employeeChoices} value={selectedEmployee} onValueChange={(next) => { setEmployeeId((next as EmployeeChoice | null)?.id ?? ""); setPage(1); }}
            itemToStringLabel={(item) => `${item.name} (${item.code})`} isItemEqualToValue={(a, b) => a.id === b.id}>
            <ComboboxInput id="punch-review-employee" placeholder="Search name or code" showClear aria-label="Employee" className="w-full" />
            <ComboboxContent>
              <ComboboxEmpty>No employees match.</ComboboxEmpty>
              <ComboboxList>{(item: EmployeeChoice) => <ComboboxItem key={item.id} value={item}>{item.name} <span className="text-muted-foreground">({item.code})</span></ComboboxItem>}</ComboboxList>
            </ComboboxContent>
          </Combobox>
        </div>
        <label className="space-y-1 text-xs font-medium text-muted-foreground">Review status<select className={cn(selectClass, "h-9")} value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
          <option value="">All punches</option><option value="unreviewed">Pending review</option><option value="reviewed">Reviewed</option></select></label>
        <label className="space-y-1 text-xs font-medium text-muted-foreground">Flag<select className={cn(selectClass, "h-9")} value={flag} onChange={(event) => { setFlag(event.target.value); setPage(1); }}>
          <option value="">All flags</option>{REVIEW_FLAGS.map((value) => <option key={value} value={value}>{flagLabel(value)}</option>)}</select></label>
        <Button variant="outline" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(!filtersOpen)} className="h-9 transition-colors">
          <Filter aria-hidden="true" />More filters{secondaryCount > 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">{secondaryCount}</span>}
          <ChevronDown aria-hidden="true" className={cn("transition-transform duration-200", filtersOpen && "rotate-180")} /></Button>
      </div>
      {filtersOpen && <div className="grid gap-3 border-t pt-3 sm:grid-cols-3">
        <label className={fieldLabelClass}>Legal entity<select className={selectClass} value={legalEntityId} onChange={(event) => { setLegalEntityId(event.target.value); setPage(1); }}>
          <option value="">All entities</option>{options?.legalEntities.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className={fieldLabelClass}>Branch<select className={selectClass} value={branchId} onChange={(event) => { setBranchId(event.target.value); setPage(1); }}>
          <option value="">All branches</option>{options?.branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className={fieldLabelClass}>Department<select className={selectClass} value={departmentId} onChange={(event) => { setDepartmentId(event.target.value); setPage(1); }}>
          <option value="">All departments</option>{options?.departments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </div>}
      {optionsError && <p role="alert" className="text-sm text-destructive">Employee and organisation choices could not be loaded: {optionsError}</p>}
      {activeChips.length > 0 && <div className="flex flex-wrap items-center gap-1.5 pt-1">
        <ul aria-label="Active filters" className="flex flex-wrap gap-1.5">{activeChips.map((chip) => <li key={chip.label}>
          <span className="inline-flex items-center gap-1 rounded-full border bg-muted/50 py-0.5 pl-2.5 pr-1 text-xs">{chip.label}
            <button type="button" aria-label={`Remove filter: ${chip.label}`} onClick={chip.clear} className="rounded-full p-0.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"><X className="size-3" aria-hidden="true" /></button>
          </span></li>)}</ul>
        <Button variant="ghost" size="sm" onClick={clearAll}>Clear filters</Button>
      </div>}
    </section>

    {error && <LoadError message={`Punch reviews could not be loaded. ${error}`} onRetry={() => void load()} />}
    {!result && !error && <TableSkeleton columns={8} />}
    {result && <div className={cn("space-y-3 transition-opacity", loading && "opacity-60")} aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid flex-1 grid-cols-3 gap-2 sm:max-w-xl">
          <SummaryCard icon={<ListChecks className="size-4" aria-hidden="true" />} label="Matching punches" value={total} />
          <SummaryCard icon={<Clock3 className="size-4" aria-hidden="true" />} label="Pending review" value={unreviewed} tone={unreviewed > 0 ? "warning" : "neutral"} />
          <SummaryCard icon={<CheckCircle2 className="size-4" aria-hidden="true" />} label="Reviewed" value={reviewed} tone="success" />
        </div>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}><RefreshCw aria-hidden="true" className={cn(loading && "animate-spin")} />Refresh</Button>
      </div>

      {result.items.length === 0 ? <EmptyState title={activeChips.length ? "No flagged punches match these filters." : "No punches are pending review."}
        description={activeChips.length ? "Clear the filters to see every flagged punch." : "Flagged punches appear here when they need a review."} /> : <>
        <div className="max-h-[65vh] overflow-auto rounded-xl border bg-card">
          <table className="w-full min-w-[900px] border-separate border-spacing-0 text-left text-sm">
            <caption className="sr-only">Flagged punches</caption>
            <thead><tr>{["Employee", "Department", "Branch", "Punch date and time", "Punch type", "Review flag", "Distance", "Review status", ""].map((heading) => <th scope="col" key={heading} className="sticky top-0 z-10 border-b bg-muted px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{heading}</th>)}</tr></thead>
            <tbody>{result.items.map((row) => <tr key={row.id} className="align-middle hover:bg-muted/40">
              <td className="border-b px-3 py-2.5"><EmployeeCell name={row.employeeName} code={null} /></td>
              <td className="border-b px-3 py-2.5">{row.department ?? "—"}</td>
              <td className="border-b px-3 py-2.5">{row.branch ?? "—"}</td>
              <td className="border-b px-3 py-2.5 whitespace-nowrap tabular-nums">{instantDateLabel(row.punchedAt, zone)}<span className="block text-xs text-muted-foreground">{timeLabel(row.punchedAt, zone)}</span></td>
              <td className="border-b px-3 py-2.5">{directionLabel(row.direction)}</td>
              <td className="border-b px-3 py-2.5"><div className="flex flex-wrap gap-1">{[...new Set(row.flags)].map((value) => <span key={value} className="rounded-md border bg-muted/50 px-1.5 py-0.5 text-xs">{flagLabel(value)}</span>)}</div></td>
              <td className="border-b px-3 py-2.5">{row.distanceBand ?? "—"}</td>
              <td className="border-b px-3 py-2.5"><StatusBadge tone={row.reviewed ? "success" : "warning"}>{row.reviewed ? "Reviewed" : "Pending review"}</StatusBadge></td>
              <td className="border-b px-3 py-2.5 text-right"><Button variant="outline" size="sm" onClick={() => { setSelected(row); setNote(""); setDialogError(null); }} aria-label={`Details for ${row.employeeName}, ${instantDateLabel(row.punchedAt, zone)}`}>Details</Button></td>
            </tr>)}</tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <p className="text-muted-foreground tabular-nums" aria-live="polite">Showing {start}–{end} of {total} matching punches</p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}><ChevronLeft aria-hidden="true" />Previous</Button>
            <Button variant="outline" size="sm" disabled={page * PAGE_SIZE >= total} onClick={() => setPage(page + 1)}>Next<ChevronRight aria-hidden="true" /></Button>
          </div>
        </div>
      </>}
    </div>}

    <Dialog open={selected !== null} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        {selected && <>
          <DialogHeader>
            <DialogTitle>{selected.employeeName}</DialogTitle>
            <DialogDescription>{directionLabel(selected.direction)} · {instantDateLabel(selected.punchedAt, zone)} {timeLabel(selected.punchedAt, zone)}</DialogDescription>
          </DialogHeader>
          {dialogError && <p role="alert" className="rounded-md border border-destructive/30 bg-danger-soft p-2.5 text-sm">{dialogError}</p>}
          <DialogSection title="Punch">
            <dl className="space-y-1.5">
              <DetailRow label="Department">{selected.department ?? "—"}</DetailRow>
              <DetailRow label="Branch">{selected.branch ?? "—"}</DetailRow>
              <DetailRow label="Legal entity">{selected.legalEntity ?? "—"}</DetailRow>
              <DetailRow label="Review status"><StatusBadge tone={selected.reviewed ? "success" : "warning"}>{selected.reviewed ? "Reviewed" : "Pending review"}</StatusBadge></DetailRow>
            </dl>
          </DialogSection>
          <DialogSection title="Location">
            <dl className="space-y-1.5">
              <DetailRow label="Distance band">{selected.distanceBand ?? "Distance unavailable"}</DetailRow>
              <DetailRow label="Coordinates">{selected.location ? `${selected.location.latitude}, ${selected.location.longitude}` : "Not visible to you for this punch"}</DetailRow>
              <DetailRow label="GPS accuracy">{selected.location ? `±${selected.location.accuracyMeters} m` : "—"}</DetailRow>
            </dl>
          </DialogSection>
          <DialogSection title="Flags">
            {selected.flags.length ? <div className="flex flex-wrap gap-1.5">{[...new Set(selected.flags)].map((value) => <span key={value} className="rounded-md border bg-muted/50 px-2 py-0.5 text-xs">{flagLabel(value)}</span>)}</div>
              : <p className="text-sm text-muted-foreground">No review flags.</p>}
          </DialogSection>
          <DialogSection title="Review history">
            {selected.history.length ? <ul className="space-y-1.5 text-sm">{selected.history.map((entry) => <li key={entry.id} className="rounded-md border bg-muted/30 p-2.5">
              <p className="text-foreground">{entry.note}</p>
              <p className="text-xs text-muted-foreground">{instantDateLabel(entry.reviewedAt, zone)} {timeLabel(entry.reviewedAt, zone)}</p></li>)}</ul>
              : <p className="text-sm text-muted-foreground">No reviews yet.</p>}
          </DialogSection>
          {!selected.reviewed && <DialogSection title="Review note">
            <label className={fieldLabelClass}>Note for this review<Textarea value={note} onChange={(event) => setNote(event.target.value)} rows={3} /></label>
          </DialogSection>}
          <DialogFooter className="flex-wrap">
            <Button variant="outline" onClick={close}>Close</Button>
            {!selected.reviewed && <Button disabled={busy || !note.trim()} onClick={() => void mark()}>Mark reviewed</Button>}
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  </div>;
}

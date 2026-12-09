"use client";

import { useCallback, useEffect, useState } from "react";
import { CircleDashed, Coffee, LogIn, LogOut, RefreshCw, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmployeeCell, EmptyState, LoadError, StatusBadge, SummaryCard, TableSkeleton } from "@/components/attendance/attendance-ui";
import { apiClient } from "@/lib/api-client";
import { activityTone, dateLabel, dayFlagLabel, durationLabel, timeLabel } from "@/lib/attendance-ui";
import { flagLabel } from "@/lib/attendance-flag-labels";
import { cn } from "cn";

type LiveItem = { employeeId: string; employeeName: string; employeeCode: string; date: string; zone: string; configured: boolean;
  shift: { name: string; startAt: string | null; endAt: string | null } | null; clockInAt: string | null; clockOutAt: string | null;
  punchCount: number; activity: string; activityLabel: string; stateLabel: string; explanation: string; attention: boolean;
  lateMinutes: number; workMinutes: number; breakMinutes: number; flags: string[]; reviewFlags: string[]; needsReview: boolean };
type LiveView = { provisional: true; date: string; timezone: string; generatedAt: string; items: LiveItem[]; total: number; page: number; pageSize: number;
  summary: { employees: number; clockedIn: number; onBreak: number; clockedOut: number; notClockedIn: number } };

const time = (instant: string | null, zone: string) => instant ? timeLabel(instant, zone) : "—";

/**
 * Today's provisional attendance for the people the viewer may read: the same reading each employee sees on My Attendance
 * (spec 51), kept apart from the processed register so neither is mistaken for the other.
 */
export function LiveAttendance() {
  const [view, setView] = useState<LiveView | null>(null);
  const [error, setError] = useState<string | null>(null); const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    try { setError(null); setView(await apiClient<LiveView>(`/api/attendance/live?page=${page}`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Live attendance could not be loaded."); }
    finally { setLoading(false); }
  }, [page]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);

  const refresh = (
    <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading} className="transition-colors">
      <RefreshCw aria-hidden="true" className={cn(loading && "animate-spin")} />Refresh
    </Button>
  );

  if (error && !view) return <LoadError message={`Live attendance could not be loaded. ${error}`} onRetry={() => void load()} />;
  if (!view) return <TableSkeleton columns={8} />;
  const cards = [
    { label: "Total employees", value: view.summary.employees, icon: <Users className="size-4" aria-hidden="true" />, tone: "neutral" as const },
    { label: "Clocked in", value: view.summary.clockedIn, icon: <LogIn className="size-4" aria-hidden="true" />, tone: "success" as const },
    { label: "On break", value: view.summary.onBreak, icon: <Coffee className="size-4" aria-hidden="true" />, tone: "warning" as const },
    { label: "Clocked out", value: view.summary.clockedOut, icon: <LogOut className="size-4" aria-hidden="true" />, tone: "info" as const },
    { label: "No punch today", value: view.summary.notClockedIn, icon: <CircleDashed className="size-4" aria-hidden="true" />, tone: "neutral" as const },
  ];

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-xs text-muted-foreground" aria-live="polite">
        Today, {dateLabel(view.date)} · last updated {time(view.generatedAt, view.timezone)} ({view.timezone})
      </p>
      {refresh}
    </div>
    <p className="rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-xs text-foreground">
      <strong className="font-semibold">Provisional.</strong> This is today&apos;s attendance as it stands. Final statuses are decided when the day is processed; this view is never payroll attendance.
    </p>
    {error && <LoadError message={`The list could not be refreshed. ${error}`} onRetry={() => void load()} />}
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">{cards.map((card) => <SummaryCard key={card.label} icon={card.icon} label={card.label} value={card.value} tone={card.tone} />)}</div>
    {view.items.length === 0 ? <EmptyState title="No employees in your attendance scope." /> :
      <div className={cn("max-h-[65vh] overflow-auto rounded-xl border bg-card transition-opacity", loading && "opacity-60")} aria-busy={loading}>
        <table className="w-full min-w-[960px] border-separate border-spacing-0 text-left text-sm">
          <caption className="sr-only">Today&apos;s provisional attendance</caption>
          <thead><tr>{["Employee", "Date", "Shift", "Clock in", "Clock out", "Working hours", "Current status", "Flags", "Record"].map((heading) => <th scope="col" key={heading} className="sticky top-0 z-10 border-b bg-muted px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{heading}</th>)}</tr></thead>
          <tbody>{view.items.map((item) => <tr key={item.employeeId} className="align-top hover:bg-muted/40">
            <td className="border-b px-3 py-2.5"><EmployeeCell name={item.employeeName} code={item.employeeCode} /></td>
            <td className="border-b px-3 py-2.5 whitespace-nowrap">{dateLabel(item.date)}</td>
            <td className="border-b px-3 py-2.5">{item.shift ? <>{item.shift.name}<span className="block text-xs text-muted-foreground tabular-nums">{time(item.shift.startAt, item.zone)}–{time(item.shift.endAt, item.zone)}</span></> : item.configured ? "No shift" : "—"}</td>
            <td className="border-b px-3 py-2.5 tabular-nums">{time(item.clockInAt, item.zone)}</td>
            <td className="border-b px-3 py-2.5 tabular-nums">{time(item.clockOutAt, item.zone)}</td>
            <td className="border-b px-3 py-2.5 tabular-nums">{item.configured ? durationLabel(item.workMinutes) : "—"}{item.breakMinutes > 0 && <span className="block text-xs text-muted-foreground">Break {durationLabel(item.breakMinutes)}</span>}</td>
            <td className="border-b px-3 py-2.5">
              <StatusBadge tone={item.attention ? "danger" : activityTone(item.activity)}>{item.activityLabel}</StatusBadge>
              {item.stateLabel !== item.activityLabel && <span className="mt-1 block text-xs text-muted-foreground">{item.stateLabel}</span>}
            </td>
            <td className="border-b px-3 py-2.5 text-xs text-muted-foreground">
              {[...item.flags.map(dayFlagLabel), ...item.reviewFlags.map(flagLabel)].join(", ") || "—"}
              {item.needsReview && <span className="mt-1 block font-medium text-foreground">Needs punch review</span>}
            </td>
            <td className="border-b px-3 py-2.5"><span className="inline-flex rounded-md border px-2 py-0.5 text-xs text-muted-foreground">Provisional</span></td>
          </tr>)}</tbody>
        </table>
      </div>}
    {view.total > view.pageSize && <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <p className="text-muted-foreground tabular-nums">Showing {(page - 1) * view.pageSize + 1}–{Math.min(page * view.pageSize, view.total)} of {view.total}</p>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
        <Button variant="outline" size="sm" disabled={page * view.pageSize >= view.total} onClick={() => setPage(page + 1)}>Next</Button>
      </div>
    </div>}
  </div>;
}

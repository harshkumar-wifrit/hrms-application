"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, ArrowRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmployeeCell, EmptyState, LoadError, StatusBadge, TableSkeleton } from "@/components/attendance/attendance-ui";
import { apiClient } from "@/lib/api-client";
import { dateLabel, exceptionStateLabel, exceptionStateTone, exceptionTypeLabels } from "@/lib/attendance-ui";
import { cn } from "cn";

type Exception = { id: string; employeeName: string; employeeCode: string; date: string; type: string;
  owner: string; state: string; nextAction: string; href: string };
type Result = { items: Exception[]; total: number; page: number };
const PAGE_SIZE = 100;

export function AttendanceExceptionsList({ from, to, employeeId, legalEntityId, branchId, departmentId }: {
  from: string; to: string; employeeId: string; legalEntityId: string; branchId: string; departmentId: string;
}) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    const query = new URLSearchParams({ from, to, page: String(page) });
    for (const [key, value] of Object.entries({ employeeId, legalEntityId, branchId, departmentId })) if (value) query.set(key, value);
    setLoading(true);
    try { setError(null); setData(await apiClient<Result>(`/api/attendance/exceptions?${query}`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Exceptions could not be loaded."); }
    finally { setLoading(false); }
  }, [from, to, page, employeeId, legalEntityId, branchId, departmentId]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);
  useEffect(() => { queueMicrotask(() => setPage(1)); }, [from, to, employeeId, legalEntityId, branchId, departmentId]);

  const refresh = <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
    <RefreshCw aria-hidden="true" className={cn(loading && "animate-spin")} />Refresh</Button>;

  if (error && !data) return <LoadError message={`Exceptions could not be loaded. ${error}`} onRetry={() => void load()} />;
  if (!data) return <TableSkeleton columns={6} />;
  const start = data.total > 0 ? (page - 1) * PAGE_SIZE + 1 : 0;
  const end = Math.min(page * PAGE_SIZE, data.total);

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground tabular-nums">{data.total}</span> open {data.total === 1 ? "exception" : "exceptions"} in this range. Corrections and completed reviews remove resolved items.</p>
      {refresh}
    </div>
    {error && <LoadError message={`The list could not be refreshed. ${error}`} onRetry={() => void load()} />}
    {data.items.length === 0 ? <EmptyState title="No attendance exceptions found." description="Nothing needs action for the selected dates and filters." /> : <>
      <div className={cn("max-h-[65vh] overflow-auto rounded-xl border bg-card transition-opacity", loading && "opacity-60")} aria-busy={loading}>
        <table className="w-full min-w-[820px] border-separate border-spacing-0 text-left text-sm">
          <caption className="sr-only">Open attendance exceptions</caption>
          <thead><tr>{["Employee", "Date", "Exception", "Assigned reviewer", "Status", "Next step"].map((heading) => <th scope="col" key={heading} className="sticky top-0 z-10 border-b bg-muted px-3 py-2.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{heading}</th>)}</tr></thead>
          <tbody>{data.items.map((item) => <tr key={item.id} className="align-middle hover:bg-muted/40">
            <td className="border-b px-3 py-2.5"><EmployeeCell name={item.employeeName} code={item.employeeCode} /></td>
            <td className="border-b px-3 py-2.5 whitespace-nowrap">{dateLabel(item.date)}</td>
            <td className="border-b px-3 py-2.5"><div className="flex flex-wrap gap-1">{exceptionTypeLabels(item.type).map((label) => <span key={label} className="rounded-md border bg-muted/50 px-1.5 py-0.5 text-xs">{label}</span>)}</div></td>
            <td className="border-b px-3 py-2.5">{item.owner}</td>
            <td className="border-b px-3 py-2.5"><StatusBadge tone={exceptionStateTone(item.state)}>{exceptionStateLabel(item.state)}</StatusBadge></td>
            <td className="border-b px-3 py-2.5"><Link className="inline-flex items-center gap-1 rounded-md font-medium text-primary underline-offset-4 transition-colors hover:underline focus-visible:outline-2 focus-visible:outline-ring" href={item.href}>{item.nextAction}<ArrowRight className="size-3.5" aria-hidden="true" /></Link></td>
          </tr>)}</tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="text-muted-foreground tabular-nums" aria-live="polite">Showing {start}–{end} of {data.total}</p>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" disabled={page === 1} onClick={() => setPage((value) => value - 1)}><ChevronLeft aria-hidden="true" />Previous</Button>
          <Button variant="outline" size="sm" disabled={page * PAGE_SIZE >= data.total} onClick={() => setPage((value) => value + 1)}>Next<ChevronRight aria-hidden="true" /></Button>
        </div>
      </div>
    </>}
  </div>;
}

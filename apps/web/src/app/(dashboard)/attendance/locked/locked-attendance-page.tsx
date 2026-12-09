"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiClient } from "@/lib/api-client";

type Day = { id: string; employeeName: string; employeeCode: string; date: string; status: string; netMinutes: number | null;
  payableFraction: number; lopFraction: number; lockId: string };
type Adjustment = { id: string; employeeId: string; date: string; beforeStatus: string; afterStatus: string;
  payableDelta: number; lopDelta: number; status: string; reason: string };
type Page<T> = { items: T[]; total: number; page: number };
const today = () => new Date().toISOString().slice(0, 10);
export function LockedAttendancePage() {
  const [from, setFrom] = useState(() => `${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [page, setPage] = useState(1);
  const [days, setDays] = useState<Page<Day> | null>(null);
  const [adjustments, setAdjustments] = useState<Page<Adjustment> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const query = new URLSearchParams({ from, to, page: String(page) });
    try { setError(null); const [locked, changed] = await Promise.all([
      apiClient<Page<Day>>(`/api/attendance/locked/days?${query}`),
      apiClient<Page<Adjustment>>(`/api/attendance/locked/adjustments?${query}`),
    ]); setDays(locked); setAdjustments(changed); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Locked attendance could not be loaded."); }
  }, [from, to, page]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);
  return <div className="space-y-5"><div><h1 className="text-2xl font-semibold">Locked attendance</h1><p className="text-sm text-muted-foreground">Finalized attendance figures and later adjustments. Overrides do not change the finalized figures shown here.</p></div>
    <div className="flex flex-wrap items-end gap-3"><label className="text-sm">From<Input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(1); }} /></label><label className="text-sm">To<Input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(1); }} /></label><Button variant="outline" onClick={() => void load()}>Refresh</Button></div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}{!days && !error && <p role="status">Loading locked attendance…</p>}
    {days && <section className="space-y-3"><h2 className="font-semibold">Finalized days ({days.total})</h2>{days.items.length ? <div className="overflow-x-auto rounded-xl border"><table className="w-full min-w-[600px] text-left text-sm"><thead><tr>{["Employee", "Date", "Status", "Net minutes", "Payable", "Loss of pay"].map((label) => <th key={label} className="p-3">{label}</th>)}</tr></thead><tbody>{days.items.map((day) => <tr key={`${day.lockId}:${day.id}`} className="border-t"><td className="p-3">{day.employeeName} ({day.employeeCode})</td><td className="p-3">{day.date}</td><td className="p-3 capitalize">{day.status.replaceAll("_", " ")}</td><td className="p-3">{day.netMinutes ?? "—"}</td><td className="p-3">{day.payableFraction}</td><td className="p-3">{day.lopFraction}</td></tr>)}</tbody></table></div> : <p className="rounded border p-6 text-sm text-muted-foreground">No finalized attendance in this range.</p>}<div className="flex gap-2"><Button variant="outline" disabled={page === 1} onClick={() => setPage((value) => value - 1)}>Previous</Button><Button variant="outline" disabled={page * 100 >= days.total} onClick={() => setPage((value) => value + 1)}>Next</Button></div></section>}
    {adjustments && <section className="space-y-3"><h2 className="font-semibold">Post-lock adjustments ({adjustments.total})</h2>{adjustments.items.length ? <div className="overflow-x-auto rounded-xl border"><table className="w-full min-w-[650px] text-left text-sm"><thead><tr>{["Date", "Before", "After", "Payable delta", "Loss-of-pay delta", "State", "Reason"].map((label) => <th key={label} className="p-3">{label}</th>)}</tr></thead><tbody>{adjustments.items.map((item) => <tr key={item.id} className="border-t"><td className="p-3">{item.date}</td><td className="p-3">{item.beforeStatus}</td><td className="p-3">{item.afterStatus}</td><td className="p-3">{item.payableDelta}</td><td className="p-3">{item.lopDelta}</td><td className="p-3">{item.status}</td><td className="p-3">{item.reason}</td></tr>)}</tbody></table></div> : <p className="rounded border p-6 text-sm text-muted-foreground">No adjustments in this range.</p>}</section>}
  </div>;
}

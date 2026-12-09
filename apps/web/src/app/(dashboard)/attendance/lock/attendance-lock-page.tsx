"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiClient } from "@/lib/api-client";

type Checklist = { entity: { id: string; name: string }; period: { start: string; end: string; plannedLockDate: string };
  counts: { unprocessed: number; pendingRegularizations: number; pendingLeave: number; unreviewedPunches: number; absences: number; pinned: number;
    outstandingRecomputation: boolean; leaveIntegration: string; items: { type: string; employee: string; date: string; owner: string }[] };
  activeLockId: string | null; history: { id: string; lockedAt: string; lockedBy: string; reopenedAt: string | null; reopenReason: string | null }[] };

export function AttendanceLockPage() {
  const [legalEntityId, setLegalEntityId] = useState(""); const [onDate, setOnDate] = useState("");
  const [entities, setEntities] = useState<{ id: string; name: string }[]>([]);
  const [view, setView] = useState<Checklist | null>(null); const [reason, setReason] = useState("");
  const [ack, setAck] = useState({ acknowledgeUnreviewed: false, acknowledgePendingRequests: false, acknowledgePendingLeave: false, acknowledgeAbsences: false, acknowledgePinned: false });
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  useEffect(() => { queueMicrotask(() => void apiClient<{ items: { id: string; name: string }[] }>("/api/attendance/lock/entities")
    .then((result) => setEntities(result.items)).catch((cause) => setError(cause instanceof Error ? cause.message : "Entities could not be loaded."))); }, []);
  const load = async () => { setBusy(true); setError(null);
    try { setView(await apiClient<Checklist>(`/api/attendance/lock/checklist?${new URLSearchParams({ legalEntityId, onDate })}`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Checklist could not be loaded."); }
    finally { setBusy(false); } };
  const lock = async () => { if (!view) return; setBusy(true); setError(null);
    try { await apiClient("/api/attendance/lock", { method: "POST", body: { legalEntityId, onDate, ...ack, reason } }); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The period could not be locked."); }
    finally { setBusy(false); } };
  const reopen = async () => { if (!view?.activeLockId) return; setBusy(true); setError(null);
    try { await apiClient(`/api/attendance/lock/${view.activeLockId}/reopen`, { method: "POST", body: { reason } }); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The period could not be reopened."); }
    finally { setBusy(false); } };
  const items: Array<[keyof typeof ack, string, number]> = view ? [
    ["acknowledgeUnreviewed", "Unreviewed punches", view.counts.unreviewedPunches],
    ["acknowledgePendingRequests", "Pending regularizations", view.counts.pendingRegularizations],
    ["acknowledgePendingLeave", "Pending leave", view.counts.pendingLeave],
    ["acknowledgeAbsences", "Absences without leave", view.counts.absences],
    ["acknowledgePinned", "HR-corrected days", view.counts.pinned],
  ] : [];
  return <div className="max-w-3xl space-y-5"><div><h1 className="text-2xl font-semibold">Attendance lock</h1><p className="text-sm text-muted-foreground">Review the period before finalizing it. Open items remain visible after acknowledgement.</p></div>
    <div className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2"><label className="text-sm">Legal entity<select className="mt-1 w-full rounded-md border p-2" value={legalEntityId} onChange={(event) => setLegalEntityId(event.target.value)}><option value="">Select an entity</option>{entities.map((entity) => <option key={entity.id} value={entity.id}>{entity.name}</option>)}</select></label><label className="text-sm">Date in the period<Input type="date" value={onDate} onChange={(event) => setOnDate(event.target.value)} /></label><div className="sm:col-span-2"><Button disabled={busy || !legalEntityId || !onDate} onClick={() => void load()}>Load checklist</Button></div></div>
    {error && <p role="alert" className="rounded border border-destructive p-3 text-sm text-destructive">{error}</p>}
    {view && <div className="space-y-4 rounded-xl border p-5"><div><h2 className="font-semibold">{view.entity.name} · {view.period.start} to {view.period.end}</h2><p className="text-sm text-muted-foreground">Planned lock date: {view.period.plannedLockDate} · {view.activeLockId ? "Locked" : "Open"}</p></div>
      <p className="rounded border p-3 text-sm">{view.counts.unprocessed} unprocessed employee-days. {view.counts.outstandingRecomputation ? "A recomputation job is still outstanding. " : ""}All days and queued recomputations must finish before locking.</p>
      {items.map(([key, label, count]) => <label key={key} className="flex items-start gap-2 rounded border p-3 text-sm"><input type="checkbox" checked={ack[key]} onChange={(event) => setAck((old) => ({ ...old, [key]: event.target.checked }))} /><span>{label}: {count}. I acknowledge these open items.</span></label>)}
      <p className="text-xs text-muted-foreground">{view.counts.leaveIntegration}</p>
      {view.counts.items.length > 0 && <div><h3 className="font-medium">Open items and owners</h3><div className="max-h-64 overflow-auto rounded border"><table className="w-full min-w-[560px] text-left text-sm"><thead><tr>{["Employee", "Date", "Item", "Owner"].map((heading) => <th key={heading} className="p-2">{heading}</th>)}</tr></thead><tbody>{view.counts.items.map((item, index) => <tr key={`${item.type}:${item.employee}:${item.date}:${index}`} className="border-t"><td className="p-2">{item.employee}</td><td className="p-2">{item.date}</td><td className="p-2 capitalize">{item.type.replaceAll("_", " ")}</td><td className="p-2">{item.owner}</td></tr>)}</tbody></table></div></div>}
      <div><h3 className="font-medium">Lock history</h3>{view.history.length ? <ul className="mt-2 space-y-1 text-sm">{view.history.map((entry) => <li key={entry.id} className="rounded border p-2">Locked {new Date(entry.lockedAt).toLocaleString()} · {entry.reopenedAt ? `Reopened ${new Date(entry.reopenedAt).toLocaleString()}: ${entry.reopenReason ?? ""}` : "Active"}</li>)}</ul> : <p className="text-sm text-muted-foreground">No previous lock.</p>}</div>
      <label className="block text-sm">Reason<Textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} /></label>
      {view.activeLockId ? <Button variant="outline" disabled={busy || !reason.trim()} onClick={() => void reopen()}>Reopen period</Button> : <Button disabled={busy || !reason.trim() || view.counts.unprocessed > 0 || view.counts.outstandingRecomputation} onClick={() => void lock()}>Lock attendance</Button>}
    </div>}
  </div>;
}

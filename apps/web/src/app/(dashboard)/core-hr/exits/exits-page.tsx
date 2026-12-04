"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { apiClient, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/states";

type Exit = { id: string; employee: { name: string; code: string }; manager: { name: string } | null;
  status: string; proposedLastWorkingDay: string; agreedLastWorkingDay: string | null;
  approvalRequestId: string | null; notice: { length: number; unit: string; source: string; policyVersion: number | null; shortfallDays: number };
  preferredLastWorkingDay: string | null; requestedDecision: string; finalDecision: string | null; reason: string };

export function ExitsPage() {
  const [items, setItems] = useState<Exit[] | null>(null);
  const [today, setToday] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState({ legalEntityId: "", branchId: "", departmentId: "", month: "", status: "open" });
  const [selected, setSelected] = useState<Exit | null>(null);
  const [agreed, setAgreed] = useState("");
  const [reason, setReason] = useState("");
  const [decision, setDecision] = useState("none");
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => {
    const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => !!value));
    apiClient<{ items: Exit[]; today: string }>(`/api/resignations/managed?${query}`)
      .then((data) => { setItems(data.items); setToday(data.today); setError(null); })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load exits"));
  }, [filters]);
  useEffect(() => { reload(); }, [reload]);
  const choose = (item: Exit) => { setSelected(item); setAgreed(item.agreedLastWorkingDay ?? item.proposedLastWorkingDay);
    setReason(""); setDecision(item.finalDecision ?? "none"); };
  const prepare = async () => {
    if (!selected) return; setBusy(true);
    try {
      const { item } = await apiClient<{ item: Exit }>(`/api/resignations/managed/${selected.id}/acceptance`, {
        method: "POST", body: { agreedLastWorkingDay: agreed, adjustmentReason: reason || null, finalDecision: decision },
      });
      setSelected(item); toast.success("Acceptance details saved. Complete the final HR approval in Requests."); reload();
    } catch (err) { toast.error(err instanceof ApiError ? err.message : "Could not save acceptance"); }
    finally { setBusy(false); }
  };
  return <main className="flex flex-col gap-5 pb-10">
    <header><h1 className="text-2xl font-semibold">Exits</h1><p className="text-sm text-muted-foreground">Review open and accepted resignations.</p></header>
    <Card className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5">
      {(["legalEntityId", "branchId", "departmentId"] as const).map((key) => <label key={key} className="flex flex-col gap-1 text-sm">
        {key === "legalEntityId" ? "Legal entity ID" : key === "branchId" ? "Branch ID" : "Department ID"}
        <input className="rounded-md border bg-background p-2" value={filters[key]} onChange={(event) => setFilters({ ...filters, [key]: event.target.value })} />
      </label>)}
      <label className="flex flex-col gap-1 text-sm">Month<input className="rounded-md border bg-background p-2" type="month" value={filters.month} onChange={(event) => setFilters({ ...filters, month: event.target.value })} /></label>
      <label className="flex flex-col gap-1 text-sm">Status<select className="rounded-md border bg-background p-2" value={filters.status} onChange={(event) => setFilters({ ...filters, status: event.target.value })}>
        <option value="open">Open</option><option value="accepted">Accepted</option><option value="">All</option></select></label>
    </Card>
    {error && <ErrorState message={error} onRetry={reload} />}
    {!items && !error && <LoadingState variant="cards" count={3} />}
    {items?.length === 0 && <Card className="p-6 text-sm text-muted-foreground">No resignations match these filters.</Card>}
    <div className="grid gap-3 lg:grid-cols-2">{items?.map((item) => <Card key={item.id} className="space-y-2 p-4">
      <h2 className="font-semibold">{item.employee.name} · {item.employee.code}</h2>
      <p className="text-sm">Manager: {item.manager?.name ?? "None"} · Status: {item.status.replaceAll("_", " ")}</p>
      <p className="text-sm">Notice: {item.notice.length} {item.notice.unit} ({item.notice.source}{item.notice.policyVersion ? ` v${item.notice.policyVersion}` : ""})</p>
      <p className="text-sm">Proposed: {item.proposedLastWorkingDay} · Agreed: {item.agreedLastWorkingDay ?? "Pending"}</p>
      <p className="text-sm">Remaining: {today ? Math.max(0, Math.round((Date.parse(`${item.agreedLastWorkingDay ?? item.proposedLastWorkingDay}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000)) : "…"} days</p>
      <Button variant="outline" size="sm" onClick={() => choose(item)}>Review</Button>
    </Card>)}</div>
    {selected && <Card className="space-y-3 p-4" aria-labelledby="review-heading">
      <h2 id="review-heading" className="text-lg font-semibold">Review {selected.employee.name}</h2>
      <p className="text-sm">Reason: {selected.reason}</p>
      <p className="text-sm">Preferred day: {selected.preferredLastWorkingDay ?? "None"}. Shortfall: {selected.notice.shortfallDays} days.</p>
      <p className="text-sm">Requested: {selected.requestedDecision}. Proposed: {selected.proposedLastWorkingDay}.</p>
      <label className="flex flex-col gap-1 text-sm">Agreed last working day<input className="rounded-md border bg-background p-2" type="date" value={agreed} onChange={(event) => setAgreed(event.target.value)} /></label>
      <label className="flex flex-col gap-1 text-sm">Reason for date adjustment<textarea className="rounded-md border bg-background p-2" value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <label className="flex flex-col gap-1 text-sm">Waiver or buyout decision<select className="rounded-md border bg-background p-2" value={decision} onChange={(event) => setDecision(event.target.value)}>
        {["none", "waiver", "buyout", "declined"].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      <div className="flex flex-wrap gap-2"><Button disabled={busy || !agreed} onClick={prepare}>Save acceptance details</Button>
        {selected.approvalRequestId && <Link className="underline self-center text-sm" href={`/requests?view=waiting&requestId=${selected.approvalRequestId}`}>Open approval to accept or reject</Link>}</div>
    </Card>}
  </main>;
}

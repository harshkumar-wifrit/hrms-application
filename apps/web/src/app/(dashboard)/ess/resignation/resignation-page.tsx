"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { apiClient, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorState, LoadingState } from "@/components/states";

type Notice = { submittedOn: string; proposedLastWorkingDay: string; duration: { length: number; unit: string };
  source: { kind: string; policyVersion: number | null }; shortfallDays: number };
type Item = { id: string; status: string; category: string; reason: string; proposedLastWorkingDay: string;
  agreedLastWorkingDay: string | null; approvalRequestId: string | null; notice: { length: number; unit: string;
    source: string; policyVersion: number | null; shortfallDays: number }; requestedDecision: string };

export function ResignationPage() {
  const [items, setItems] = useState<Item[] | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState("career");
  const [reason, setReason] = useState("");
  const [preferred, setPreferred] = useState("");
  const [decision, setDecision] = useState("none");
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => {
    apiClient<{ items: Item[] }>("/api/resignations/mine")
      .then((data) => { setItems(data.items); setError(null); })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load resignations"));
  }, []);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => {
    let ignore = false;
    const query = preferred ? `?preferredLastWorkingDay=${encodeURIComponent(preferred)}` : "";
    apiClient<{ calculation: Notice }>(`/api/resignations/preview${query}`)
      .then(({ calculation }) => { if (!ignore) { setNotice(calculation); setError(null); } })
      .catch((err) => { if (!ignore) { setNotice(null); setError(err instanceof ApiError ? err.message : "Could not calculate notice"); } });
    return () => { ignore = true; };
  }, [preferred]);
  // An accepted resignation whose last day has not passed keeps the form closed (the API refuses a second one).
  const open = items?.some((item) => item.status === "pending" || item.status === "sent_back"
    || (item.status === "accepted" && !!notice && (item.agreedLastWorkingDay ?? item.proposedLastWorkingDay) >= notice.submittedOn));
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true);
    try {
      await apiClient("/api/resignations/mine", { method: "POST", body: {
        category, reason, preferredLastWorkingDay: preferred || null, requestedDecision: decision,
      } });
      toast.success("Resignation submitted"); setReason(""); reload();
    } catch (err) { toast.error(err instanceof ApiError ? err.message : "Could not submit resignation"); }
    finally { setBusy(false); }
  };
  const act = async (item: Item, action: "withdraw" | "resubmit") => {
    setBusy(true);
    try { await apiClient(`/api/resignations/mine/${item.id}/${action}`, { method: "POST" });
      toast.success(action === "withdraw" ? "Resignation withdrawn" : "Resignation resubmitted"); reload(); }
    catch (err) { toast.error(err instanceof ApiError ? err.message : "Could not update resignation"); }
    finally { setBusy(false); }
  };

  return <main className="mx-auto flex max-w-3xl flex-col gap-5 pb-10">
    <header><h1 className="text-2xl font-semibold">Resignation</h1>
      <p className="text-sm text-muted-foreground">Review your notice calculation before submitting.</p></header>
    {error && <ErrorState message={error} onRetry={reload} />}
    {!items && !error && <LoadingState variant="cards" count={2} />}
    {items?.map((item) => <Card key={item.id} className="space-y-2 p-4">
      <h2 className="font-semibold">{item.category} · {item.status.replaceAll("_", " ")}</h2>
      <p className="text-sm">{item.reason}</p>
      <p className="text-sm">Notice: {item.notice.length} {item.notice.unit} from {item.notice.source}{item.notice.policyVersion ? ` v${item.notice.policyVersion}` : ""}.</p>
      <p className="text-sm">Proposed last day: {item.proposedLastWorkingDay}. {item.agreedLastWorkingDay ? `Agreed: ${item.agreedLastWorkingDay}.` : ""}</p>
      <p className="text-sm">Approval: {item.approvalRequestId ? <Link className="underline" href={`/requests?view=mine&requestId=${item.approvalRequestId}`}>View progress</Link> : "Pending"}</p>
      {(item.status === "pending" || item.status === "sent_back") && <div className="flex flex-wrap gap-2">
        {item.status === "sent_back" && <Button disabled={busy} onClick={() => act(item, "resubmit")}>Resubmit</Button>}
        <Button variant="outline" disabled={busy} onClick={() => act(item, "withdraw")}>Withdraw</Button>
      </div>}
    </Card>)}
    {items && !open && <Card className="p-4"><form className="flex flex-col gap-4" onSubmit={submit}>
      <h2 className="text-lg font-semibold">Submit a resignation</h2>
      <label className="flex flex-col gap-1 text-sm">Reason category
        <select className="rounded-md border bg-background p-2" value={category} onChange={(event) => setCategory(event.target.value)}>
          {["career", "personal", "relocation", "health", "compensation", "other"].map((value) => <option key={value} value={value}>{value}</option>)}
        </select></label>
      <label className="flex flex-col gap-1 text-sm">Explanation
        <textarea className="min-h-28 rounded-md border bg-background p-2" value={reason} onChange={(event) => setReason(event.target.value)} required maxLength={2000} /></label>
      <label className="flex flex-col gap-1 text-sm">Preferred last working day (optional)
        <input className="rounded-md border bg-background p-2" type="date" value={preferred} onChange={(event) => setPreferred(event.target.value)} /></label>
      {notice && <div className="rounded-md border p-3 text-sm" aria-live="polite">
        <p>Submission day: {notice.submittedOn}</p>
        <p>Notice: {notice.duration.length} {notice.duration.unit} from {notice.source.kind}{notice.source.policyVersion ? ` v${notice.source.policyVersion}` : ""}</p>
        <p className="font-medium">Proposed last working day: {notice.proposedLastWorkingDay}</p>
        {notice.shortfallDays > 0 && <p>Preferred day is {notice.shortfallDays} days earlier than the proposal.</p>}
      </div>}
      {notice && notice.shortfallDays > 0 && <label className="flex flex-col gap-1 text-sm">Shortfall request
        <select className="rounded-md border bg-background p-2" value={decision} onChange={(event) => setDecision(event.target.value)}>
          <option value="none">No request</option><option value="waiver">Waiver</option><option value="buyout">Buyout</option>
        </select></label>}
      <Button type="submit" disabled={busy || !notice || !reason.trim()}>Submit resignation</Button>
    </form></Card>}
  </main>;
}

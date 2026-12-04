"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { apiClient, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export function NoticeOverride({ employeeId, editable }: { employeeId: string; editable: boolean }) {
  const [duration, setDuration] = useState<{ length: number; unit: "days" | "months" } | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!editable) return;
    apiClient<{ item: { duration: typeof duration } }>(`/api/resignations/employees/${employeeId}/notice-override`)
      .then(({ item }) => { setDuration(item.duration); setLoaded(true); })
      .catch(() => setLoaded(true));
  }, [employeeId, editable]);
  if (!editable) return null;
  const save = async () => {
    setBusy(true);
    try { await apiClient(`/api/resignations/employees/${employeeId}/notice-override`, { method: "PUT", body: { duration } });
      toast.success("Contract notice override saved"); }
    catch (err) { toast.error(err instanceof ApiError ? err.message : "Could not save override"); }
    finally { setBusy(false); }
  };
  return <Card><CardHeader><CardTitle>Contract notice period</CardTitle></CardHeader><CardContent className="space-y-3">
    {!loaded ? <p className="text-sm">Loading notice term…</p> : <>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={duration !== null}
        onChange={(event) => setDuration(event.target.checked ? { length: 30, unit: "days" } : null)} />Employee-specific override</label>
      {duration && <div className="flex flex-wrap gap-2">
        <label className="flex flex-col gap-1 text-sm">Length<input className="w-28 rounded-md border bg-background p-2" type="number" min={1} max={3650} value={duration.length}
          onChange={(event) => setDuration({ ...duration, length: Number(event.target.value) })} /></label>
        <label className="flex flex-col gap-1 text-sm">Unit<select className="rounded-md border bg-background p-2" value={duration.unit}
          onChange={(event) => setDuration({ ...duration, unit: event.target.value as "days" | "months" })}>
          <option value="days">Days</option><option value="months">Months</option></select></label>
      </div>}
      <p className="text-xs text-muted-foreground">When empty, the published company policy applies. Changes are audited.</p>
      <Button size="sm" disabled={busy || (!!duration && (!Number.isInteger(duration.length) || duration.length < 1))} onClick={save}>Save notice term</Button>
    </>}
  </CardContent></Card>;
}

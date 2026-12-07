"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { apiClient, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

type Duration = { length: number; unit: "days" | "months" };

/** Who sees what: the employee reads their own term; HR with `employee:write` on someone else edits it. */
export function NoticeOverride({ employeeId, editable, isSelf }: { employeeId: string; editable: boolean; isSelf: boolean }) {
  if (isSelf) return <MyNoticeTerm />;
  if (!editable) return null;
  return <NoticeOverrideEditor employeeId={employeeId} />;
}

const formatDuration = (duration: Duration | null): string => {
  if (!duration) return "Not configured";
  const unit = duration.unit === "days" ? (duration.length === 1 ? "day" : "days") : (duration.length === 1 ? "month" : "months");
  return `${duration.length} ${unit}`;
};

/** Read-only: the applicable term, the company default, whether an override applies, and where the term comes from. */
function MyNoticeTerm() {
  const [term, setTerm] = useState<{ duration: Duration | null; source: "contract" | "policy" | null; policyVersion: number | null;
    companyDefault: Duration | null; override: Duration | null } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    apiClient<{ item: NonNullable<typeof term> }>("/api/resignations/mine/notice-term")
      .then(({ item }) => setTerm(item))
      .catch(() => setFailed(true));
  }, []);
  if (failed) return null;
  const source = !term ? "" : term.source === "contract" ? "Employee-specific contract override"
    : term.source === "policy" ? `Company policy${term.policyVersion ? ` (version ${term.policyVersion})` : ""}` : "Not configured";
  return <Card><CardHeader><CardTitle>Contract notice period</CardTitle></CardHeader><CardContent>
    {!term ? <p className="text-sm">Loading notice term…</p> : <dl className="grid gap-2 text-sm sm:grid-cols-2">
      <div><dt className="text-muted-foreground">Applicable notice</dt><dd className="font-medium">{formatDuration(term.duration)}</dd></div>
      <div><dt className="text-muted-foreground">Company default</dt><dd>{formatDuration(term.companyDefault)}</dd></div>
      <div><dt className="text-muted-foreground">Employee-specific override</dt><dd>{term.override ? "Yes" : "No"}</dd></div>
      <div><dt className="text-muted-foreground">Source</dt><dd>{source}</dd></div>
      <p className="text-xs text-muted-foreground sm:col-span-2">Set by HR. You can view this term but cannot change it.</p>
    </dl>}
  </CardContent></Card>;
}

function NoticeOverrideEditor({ employeeId }: { employeeId: string }) {
  const [duration, setDuration] = useState<Duration | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    apiClient<{ item: { duration: Duration | null } }>(`/api/resignations/employees/${employeeId}/notice-override`)
      .then(({ item }) => { setDuration(item.duration); setLoaded(true); })
      .catch(() => setLoaded(true));
  }, [employeeId]);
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

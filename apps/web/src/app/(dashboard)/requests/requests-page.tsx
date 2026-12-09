"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Clock3, FilePlus2, Inbox, RefreshCw, Send, X } from "lucide-react";
import { toast } from "sonner";
import {
  PROFILE_CHANGE_LABELS,
  type ApprovalInboxResponse,
  type ApprovalRequestDetail,
  type EmployeeDetail,
  type MyApprovalsResponse,
  type ProfileChangeInput,
  type ProfileChangeItem,
  type ProfileChangeListResponse,
  profileChangeInputSchema,
} from "@hrms/shared";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { apiClient, ApiError } from "@/lib/api-client";
import { StatusBadge } from "@/components/status-badge";
import { formatSubmittedOn, type RequestsPageMode, type RequestsView } from "@/lib/requests-views";

type View = RequestsView;
type ResignationDetail = { category: string; reason: string; submittedOn: string; preferredLastWorkingDay: string | null;
  proposedLastWorkingDay: string; agreedLastWorkingDay: string | null; notice: { length: number; unit: string; source: string; shortfallDays: number };
  requestedDecision: string; finalDecision: string | null; employee: { name: string; code: string } };
type RegularizationDetail = { date: string; kind: string; reason: string; requestedInAt: string | null; requestedOutAt: string | null;
  status: string; evidence: { id: string; filename: string; status: string } | null;
  currentDay: { status: string; explanation: unknown; netMinutes: number | null } | null;
  punches: { id: string; direction: string; at: string; flags: string[]; distanceBand: string | null }[];
  period: { start: string; end: string; count: number; cap: number } };
type Row = { id: string; requestId: string; label: string; status: string; submittedAt: string; ageHours: number | null; holder: string | null; dueAt: string | null; requester: string | null; payload: Record<string, unknown> };
const ageLabel = (hours: number | null) => hours === null ? "Just submitted" : hours < 24 ? `${hours}h waiting` : `${Math.floor(hours / 24)}d waiting`;
const relativeTime = (date: string) => {
  const delta = new Date(date).getTime() - Date.now();
  const minutes = Math.floor(Math.abs(delta) / 60_000);
  const suffix = delta > 0 ? "from now" : "ago";
  if (minutes < 60) return `${minutes}m ${suffix}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${suffix}`;
  return `${Math.floor(hours / 24)}d ${suffix}`;
};

export function RequestsPage({ initialRequestId, initialView, mode, employeeId, timeZone }: {
  initialRequestId: string | null; initialView: View; mode: RequestsPageMode; employeeId: string | null; timeZone: string;
}) {
  const [view, setView] = useState<View>(initialView);
  const [version, setVersion] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(initialRequestId);
  // A request opened from a notice stays open even when it is not in this tab's list (e.g. HR told of a resignation
  // that is still with the manager); choosing a row from the list replaces it.
  const [linkedId, setLinkedId] = useState<string | null>(initialRequestId);
  const [showForm, setShowForm] = useState(false);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<{ key: string; message: string } | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const loadKey = `${view}:${version}`;
  const loading = loadedKey !== loadKey;
  const error = loadError?.key === loadKey ? loadError.message : null;

  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    let ignore = false;
    // "Pending approvals" / "Waiting on me" and "Request history" are the same inbox: pending steps, or decided ones.
    const load = view !== "mine"
      ? apiClient<ApprovalInboxResponse>(`/api/approvals/inbox?status=${view === "waiting" ? "pending" : "decided"}`).then((data) => data.items.map((item): Row => ({
          id: item.stepId, requestId: item.requestId, label: typeLabel(item.requestType, item.payload), status: item.stepStatus,
          submittedAt: item.submittedAt, ageHours: item.ageHours, holder: item.onBehalfOf?.name ?? null, dueAt: item.dueAt,
          requester: `${item.requester.name} · ${item.requester.code}`, payload: item.payload,
        })))
      : Promise.all([
          apiClient<MyApprovalsResponse>("/api/approvals/mine?status=all"),
          apiClient<ProfileChangeListResponse>("/api/self-service/profile-changes"),
        ]).then(([approvals, changes]) => {
          const changesByRequest = new Map(changes.items.map((item) => [item.requestId, item]));
          return approvals.items.map((item): Row => {
            const change = changesByRequest.get(item.id);
            return { id: item.id, requestId: item.id, label: change?.label ?? typeLabel(item.requestType, {}), status: change?.status ?? item.status,
              submittedAt: item.submittedAt, ageHours: item.ageHours, holder: item.currentApprover?.name ?? null, dueAt: item.dueAt,
              requester: null, payload: {} };
          });
        });
    load.then((items) => { if (!ignore) { setRows(items); setSelectedId((current) => items.some((item) => item.requestId === current) ? current : items[0]?.requestId ?? null); setLoadedKey(loadKey); } })
      .catch((err) => { if (!ignore) { setLoadError({ key: loadKey, message: err instanceof ApiError ? err.message : "Could not load requests." }); setLoadedKey(loadKey); } });
    return () => { ignore = true; };
  }, [view, version, loadKey]);

  const selected = useMemo(() => rows.find((row) => row.requestId === selectedId) ?? null, [rows, selectedId]);
  const linkedOutside = linkedId && !loading && !rows.some((row) => row.requestId === linkedId) ? linkedId : null;
  const detailRow: Row | null = linkedOutside
    ? { id: linkedOutside, requestId: linkedOutside, label: "", status: "", submittedAt: "", ageHours: null, holder: null, dueAt: null, requester: null, payload: {} }
    : selected;
  return <div className="flex min-w-0 flex-col gap-5">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">Requests</h1><p className="text-sm text-muted-foreground">{mode.selfService ? "Review approvals waiting on you or track your requests." : "Review and decide the requests routed to you."}</p></div>
      {/* Personal request features need an employee record: never the organization owner (decision OWN-1). */}
      {mode.selfService && <Button onClick={() => setShowForm((shown) => !shown)} variant={showForm ? "outline" : "default"}><FilePlus2 />{showForm ? "Close form" : "Request a profile change"}</Button>}
    </header>
    {mode.selfService && showForm && <ProfileChangeForm onSubmitted={() => { setShowForm(false); setView("mine"); refresh(); }} />}
    {mode.selfService && <PhoneForm employeeId={employeeId} />}
    <Tabs value={view} onValueChange={(v) => setView(mode.views.find((candidate) => candidate === v) ?? "waiting")}>
      <TabsList>{mode.views.map((candidate) => <TabsTrigger key={candidate} value={candidate}>{mode.labels[candidate]}</TabsTrigger>)}</TabsList>
    </Tabs>
    {error ? <ErrorState message={error} onRetry={refresh} /> : loading ? <LoadingState /> : rows.length === 0 && !linkedOutside ? <EmptyState icon={Inbox} title={emptyTitle(view)} description={view === "waiting" ? "Requests routed to you will appear here." : view === "history" ? "Requests you have decided will appear here." : "Profile changes you submit will appear here."} /> :
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(260px,0.8fr)_minmax(0,1.4fr)]">
        {rows.length === 0 ? <EmptyState icon={Inbox} title={emptyTitle(view)} description="The request you opened is shown here." /> :
        <Card className="gap-0 overflow-hidden p-0"><ul className="divide-y">{rows.map((row) => <li key={row.id}><button onClick={() => { setLinkedId(null); setSelectedId(row.requestId); }} aria-current={!linkedOutside && selectedId === row.requestId ? "true" : undefined} className={`w-full p-4 text-left hover:bg-muted/50 ${!linkedOutside && selectedId === row.requestId ? "bg-muted" : ""}`}>
          <div className="flex items-start justify-between gap-2"><span className="font-medium">{row.label}</span><StatusBadge status={row.status} /></div>
          <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">{row.requester && <span>{row.requester}</span>}<span>Submitted {formatSubmittedOn(row.submittedAt, timeZone)}</span>{view !== "history" && <span className={row.ageHours !== null && row.ageHours >= 48 ? "font-medium text-warning" : ""}>{ageLabel(row.ageHours)}</span>}{row.holder && <span>With {row.holder}</span>}{view === "mine" && row.dueAt && <span>Escalates {relativeTime(row.dueAt)}</span>}</div>
        </button></li>)}</ul></Card>}
        {detailRow ? <RequestDetail key={detailRow.requestId} row={detailRow} view={view} onChanged={refresh} /> : <Card className="p-6 text-sm text-muted-foreground">Choose a request to see its details.</Card>}
      </div>}
  </div>;
}

function emptyTitle(view: View) {
  return view === "waiting" ? "Nothing waiting on you" : view === "history" ? "No decided requests yet" : "No requests yet";
}

function typeLabel(type: string, payload: Record<string, unknown>) {
  if (type === "profile_change") return PROFILE_CHANGE_LABELS[String(payload.kind) as keyof typeof PROFILE_CHANGE_LABELS] ?? "Profile change";
  return type.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase());
}

function RequestDetail({ row, view, onChanged }: { row: Row; view: View; onChanged: () => void }) {
  const [detail, setDetail] = useState<ApprovalRequestDetail | null>(null);
  const [change, setChange] = useState<ProfileChangeItem | null>(null);
  const [resignation, setResignation] = useState<ResignationDetail | null>(null);
  const [regularization, setRegularization] = useState<RegularizationDetail | null>(null);
  const [comment, setComment] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let ignore = false;
    apiClient<{ item: ApprovalRequestDetail }>(`/api/approvals/${row.requestId}`).then((result) => { if (!ignore) setDetail(result.item); })
      .catch((err) => { if (!ignore) setError(err instanceof ApiError ? err.message : "Could not load request details."); });
    if (row.payload && Object.keys(row.payload).length && view === "waiting") {
      // Source details are loaded below when this is a profile change.
    }
    return () => { ignore = true; };
  }, [row.requestId, row.payload, view]);
  useEffect(() => {
    if (detail?.requestType !== "profile_change") return;
    apiClient<{ item: ProfileChangeItem }>(`/api/self-service/profile-changes/${detail.sourceId}`).then((result) => setChange(result.item))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load change details."));
  }, [detail?.requestType, detail?.sourceId]);
  useEffect(() => {
    if (detail?.requestType !== "resignation") return;
    apiClient<{ item: ResignationDetail }>(`/api/resignations/approval/${detail.id}`).then((result) => setResignation(result.item))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load resignation details."));
  }, [detail?.requestType, detail?.id]);
  useEffect(() => {
    if (detail?.requestType !== "regularization") return;
    apiClient<RegularizationDetail>(`/api/attendance/regularizations/${detail.sourceId}`).then(setRegularization)
      .catch((err) => setError(err instanceof ApiError ? err.message : "Could not load attendance request details."));
  }, [detail?.requestType, detail?.sourceId]);

  async function decide(action: "approve" | "reject" | "send-back") {
    if ((action === "reject" || action === "send-back") && !comment.trim()) { setError(action === "reject" ? "Add a reason before rejecting." : "Say what needs to change before sending back."); return; }
    setWorking(true); setError(null);
    try { await apiClient(`/api/approvals/${row.requestId}/${action}`, { method: "POST", body: action === "approve" ? {} : { comment } }); toast.success(action === "send-back" ? "Request sent back" : `Request ${action}d`); onChanged(); }
    catch (err) { setError(err instanceof ApiError ? err.message : "Could not update this request."); }
    finally { setWorking(false); }
  }
  if (error && !detail) return <Card className="p-5"><ErrorState message={error} /></Card>;
  if (!detail) return <Card className="p-5"><LoadingState /></Card>;
  const canDecide = view === "waiting" && (detail.can.approve || detail.can.reject || detail.can.sendBack);
  return <Card className="min-w-0 gap-5 p-5">
    {regularization && <section className="space-y-3"><h3 className="font-medium">Attendance regularization</h3>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">{[
        ["Attendance date", regularization.date], ["Request type", regularization.kind.replaceAll("_", " ")],
        ["Status", regularization.status], ["Requested clock in", regularization.requestedInAt ? new Date(regularization.requestedInAt).toLocaleString() : "No change"],
        ["Requested clock out", regularization.requestedOutAt ? new Date(regularization.requestedOutAt).toLocaleString() : "No change"],
        ["Current day", regularization.currentDay?.status ?? "Not processed"],
        ["Period allowance", `${regularization.period.count} of ${regularization.period.cap}`],
      ].map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="capitalize">{value}</dd></div>)}</dl>
      <p className="whitespace-pre-wrap text-sm"><span className="font-medium">Reason: </span>{regularization.reason}</p>
      {regularization.punches.length > 0 && <div><h4 className="text-sm font-medium">Recorded punches</h4><ul className="mt-1 space-y-1 text-sm">{regularization.punches.map((punch) => <li key={punch.id}>{punch.direction} · {new Date(punch.at).toLocaleString()}{punch.flags.length ? ` · ${punch.flags.join(", ")}` : ""}</li>)}</ul></div>}
      {regularization.evidence && <Button variant="outline" onClick={async () => {
        try { const result = await apiClient<{ url: string }>(`/api/attendance/regularizations/${detail.sourceId}/evidence`); window.open(result.url, "_blank", "noopener,noreferrer"); }
        catch (err) { setError(err instanceof ApiError ? err.message : "Could not open evidence."); }
      }}>View evidence: {regularization.evidence.filename}</Button>}
    </section>}
    {resignation && <section className="space-y-3"><h3 className="font-medium">Resignation details</h3><dl className="grid gap-2 text-sm sm:grid-cols-2">{[
      ["Employee", `${resignation.employee.name} (${resignation.employee.code})`], ["Category", resignation.category],
      ["Submitted", resignation.submittedOn], ["Preferred last day", resignation.preferredLastWorkingDay ?? "Not specified"],
      ["Proposed last day", resignation.proposedLastWorkingDay], ["Agreed last day", resignation.agreedLastWorkingDay ?? "Pending HR"],
      ["Notice", `${resignation.notice.length} ${resignation.notice.unit} (${resignation.notice.source})`],
      ["Notice shortfall", `${resignation.notice.shortfallDays} days`], ["Requested decision", resignation.requestedDecision],
      ["Final decision", resignation.finalDecision ?? "Pending HR"],
    ].map(([label, value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd>{value}</dd></div>)}</dl><p className="whitespace-pre-wrap text-sm"><span className="font-medium">Reason: </span>{resignation.reason}</p></section>}
    <div><h2 className="text-lg font-semibold">{row.label || typeLabel(detail.requestType, detail.payload)}</h2><p className="text-sm text-muted-foreground">Submitted {relativeTime(detail.submittedAt)}{row.requester ? ` by ${row.requester}` : ""}</p></div>
    {change ? <section className="space-y-3"><h3 className="font-medium">What changes</h3><dl className="space-y-2">{change.lines.map((line) => <div key={line.label} className="grid gap-1 border-b pb-2 sm:grid-cols-[150px_1fr]"><dt className="text-sm text-muted-foreground">{line.label}</dt><dd className="break-words text-sm"><span>{line.from ?? "Not set"}</span><span className="mx-2 text-muted-foreground">→</span><span>{line.to ?? "Not set"}</span></dd></div>)}</dl></section> : <section><h3 className="font-medium">Request details</h3><p className="mt-1 text-sm text-muted-foreground">{Object.entries(detail.payload).map(([key, value]) => `${key}: ${String(value)}`).join(" · ") || "No additional detail"}</p></section>}
    <section><h3 className="font-medium">Approval history</h3><ol className="mt-2 space-y-2">{detail.steps.map((step) => <li key={step.id} className="rounded-md border p-3 text-sm"><div className="flex flex-wrap items-center justify-between gap-2"><span>{step.approver?.name ?? "Approver"}</span><StatusBadge status={step.status} /></div>{step.comment && <p className="mt-1 text-muted-foreground">{step.comment}</p>}</li>)}</ol></section>
    {row.dueAt && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Clock3 className="size-4" />Escalates {relativeTime(row.dueAt)}</p>}
    {canDecide && <section className="space-y-3 border-t pt-4"><label className="text-sm font-medium" htmlFor="decision-comment">Comment {detail.can.reject || detail.can.sendBack ? "(required for reject or send back)" : "(optional for approval)"}</label><Textarea id="decision-comment" value={comment} onChange={(event) => setComment(event.target.value)} maxLength={1000} rows={3} />{error && <p role="alert" className="text-sm text-destructive">{error}</p>}<div className="flex flex-wrap gap-2">{detail.can.approve && <Button disabled={working} onClick={() => decide("approve")}><Check />Approve</Button>}{detail.can.reject && <Button variant="destructive" disabled={working || !comment.trim()} onClick={() => decide("reject")}><X />Reject</Button>}{detail.can.sendBack && <Button variant="outline" disabled={working || !comment.trim()} onClick={() => decide("send-back")}><RefreshCw />Send back</Button>}</div></section>}
    {change?.status === "sent_back" && view === "mine" && <ProfileChangeForm resubmitId={change.id} initialKind={change.kind} onSubmitted={onChanged} />}
    {detail.can.withdraw && <Button variant="outline" disabled={working} onClick={async () => { setWorking(true); try { await apiClient(`/api/approvals/${row.requestId}/withdraw`, { method: "POST", body: {} }); onChanged(); } catch (err) { setError(err instanceof ApiError ? err.message : "Could not withdraw request."); } finally { setWorking(false); } }}>Withdraw request</Button>}
  </Card>;
}

function ProfileChangeForm({ onSubmitted, resubmitId, initialKind }: { onSubmitted: () => void; resubmitId?: string; initialKind?: ProfileChangeInput["kind"] }) {
  const [kind, setKind] = useState<ProfileChangeInput["kind"]>(initialKind ?? "bank_account");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(form: FormData) {
    const value = (key: string) => String(form.get(key) ?? "");
    const data: unknown = kind === "bank_account" ? { kind, bankAccount: { accountNumber: value("accountNumber"), ifsc: value("ifsc"), bankName: value("bankName"), holderName: value("holderName"), effectiveFrom: value("effectiveFrom") } }
      : kind === "legal_name" ? { kind, name: value("name") }
      : kind === "statutory_id" ? { kind, type: value("type"), statutoryId: { idNumber: value("idNumber"), expiresOn: value("expiresOn") || null } }
      : (() => {
          const address = { line1: value("line1"), line2: value("line2") || null, city: value("city"), state: value("state"), postalCode: value("postalCode"), country: value("country") };
          return { kind, currentAddress: value("addressType") === "current" ? address : null, permanentAddress: value("addressType") === "permanent" ? address : null };
        })();
    const parsed = profileChangeInputSchema.safeParse(data);
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? "Check the fields and try again."); return; }
    setWorking(true); setError(null);
    try { await apiClient(resubmitId ? `/api/self-service/profile-changes/${resubmitId}/resubmit` : "/api/self-service/profile-changes", { method: "POST", body: parsed.data }); toast.success(resubmitId ? "Request resubmitted" : "Sent for approval"); onSubmitted(); }
    catch (err) { setError(err instanceof ApiError ? err.message : "Could not submit this request."); }
    finally { setWorking(false); }
  }
  const field = (name: string, label: string, required = true, type = "text") => <label key={name} className="grid gap-1 text-sm">{label}<Input name={name} type={type} required={required} /></label>;
  return <Card className="gap-4 p-4"><h2 className="font-semibold">{resubmitId ? "Update and resubmit" : "Request a profile change"}</h2><p className="text-sm text-muted-foreground">Sensitive changes wait for approval. Your current record stays in effect until approval.</p><form action={submit} className="grid gap-3">
    {!resubmitId && <label className="grid gap-1 text-sm">Change type<select className="h-9 rounded-md border bg-background px-3" value={kind} onChange={(event) => setKind(event.target.value as ProfileChangeInput["kind"])}><option value="bank_account">Bank account</option><option value="legal_name">Legal name</option><option value="statutory_id">Government ID</option><option value="address">Address</option></select></label>}
    {kind === "bank_account" && <div className="grid gap-3 sm:grid-cols-2">{field("accountNumber", "Account number")}{field("ifsc", "IFSC")}{field("bankName", "Bank name")}{field("holderName", "Account holder")}{field("effectiveFrom", "Effective from", true, "date")}</div>}
    {kind === "legal_name" && field("name", "Legal name")}
    {kind === "statutory_id" && <div className="grid gap-3 sm:grid-cols-2"><label className="grid gap-1 text-sm">ID type<select name="type" className="h-9 rounded-md border bg-background px-3"><option value="pan">PAN</option><option value="uan">UAN</option><option value="passport">Passport</option></select></label>{field("idNumber", "ID number")}{field("expiresOn", "Passport expiry (passport only)", false, "date")}</div>}
    {kind === "address" && <div className="grid gap-3 sm:grid-cols-2"><label className="grid gap-1 text-sm">Address type<select name="addressType" className="h-9 rounded-md border bg-background px-3"><option value="current">Current address</option><option value="permanent">Permanent address</option></select></label>{field("line1", "Address line")}{field("line2", "Address line 2", false)}{field("city", "City")}{field("state", "State")}{field("postalCode", "Postal code")}{field("country", "Country")}</div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}<div><Button disabled={working} type="submit"><Send />{resubmitId ? "Resubmit" : "Submit for approval"}</Button></div>
  </form></Card>;
}

/** The mobile-number form shows only when the caller's personal write reaches their own record: the API's check, read back. */
function PhoneForm({ employeeId }: { employeeId: string | null }) {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    if (!employeeId) return;
    let ignore = false;
    apiClient<{ item: EmployeeDetail }>(`/api/core-hr/employees/${employeeId}`)
      .then((data) => { if (!ignore) setAllowed(data.item.canEdit.personal); })
      .catch(() => { if (!ignore) setAllowed(false); });
    return () => { ignore = true; };
  }, [employeeId]);
  return allowed ? <PhoneEditor /> : null;
}

function PhoneEditor() {
  const [open, setOpen] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicateNeedsAck, setDuplicateNeedsAck] = useState(false);
  async function save(form: FormData) {
    const raw = String(form.get("phone") ?? "").trim();
    const reason = String(form.get("duplicateReason") ?? "").trim();
    setWorking(true); setError(null);
    try {
      await apiClient("/api/self-service/phone", { method: "PATCH", body: { phone: raw || null, acknowledgeDuplicate: duplicateNeedsAck, duplicateReason: duplicateNeedsAck ? reason : null } });
      toast.success("Phone number updated"); setOpen(false); setDuplicateNeedsAck(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === "DUPLICATE_SUSPECTED") setDuplicateNeedsAck(true);
      setError(err instanceof ApiError ? err.message : "Could not update your phone number.");
    }
    finally { setWorking(false); }
  }
  return <Card className="gap-3 p-4"><div className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-semibold">Phone number</h2><p className="text-sm text-muted-foreground">This low-risk change is saved immediately and audited.</p></div><Button variant="outline" onClick={() => setOpen((value) => !value)}>{open ? "Close" : "Update phone"}</Button></div>
    {open && <form action={save} className="flex flex-wrap items-end gap-2"><label className="grid min-w-56 gap-1 text-sm">New phone number<Input name="phone" maxLength={30} /></label>{duplicateNeedsAck && <><label className="grid min-w-56 gap-1 text-sm">Reason this number belongs to you<Input name="duplicateReason" maxLength={500} required /></label><p className="w-full text-sm text-muted-foreground">This number matches another employee. Confirm it is correct and give a reason to continue.</p></>}<Button disabled={working} type="submit">{duplicateNeedsAck ? "Confirm and save" : "Save"}</Button>{error && <p role="alert" className="w-full text-sm text-destructive">{error}</p>}</form>}
  </Card>;
}

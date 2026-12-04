"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { CalendarClock, Eye, UserCheck, UserX } from "lucide-react";
import { toast } from "sonner";
import {
  JOINING_ITEM_STATUS_LABELS,
  JOINING_STATUS_LABELS,
  type JoinerDetailResponse,
  type JoinerListItem,
  type JoinerListResponse,
  type JoiningFormItemView,
  type JoiningStatus,
} from "@hrms/shared";
import { EmptyState, ErrorState, LoadingState } from "@/components/states";
import { StatusBadge } from "@/components/status-badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { apiClient, ApiError } from "@/lib/api-client";
import { formatDay } from "./onboarding-format";
import { blockedVerifyMessage, JoiningItemReview } from "./joining-item-review";

type Filter = JoiningStatus | "all";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "pending", label: "Awaiting confirmation" },
  { value: "confirmed", label: "Confirmed" },
  { value: "cancelled", label: "Cancelled" },
  { value: "all", label: "All" },
];

export function OnboardingPage({ timeZone = "UTC" }: { timeZone?: string }) {
  const [filter, setFilter] = useState<Filter>("pending");
  const [version, setVersion] = useState(0);
  const [list, setList] = useState<{ key: string; items: JoinerListItem[] } | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const key = `${filter}:${version}`;
  const refresh = useCallback(() => setVersion((value) => value + 1), []);

  useEffect(() => {
    let ignore = false;
    apiClient<JoinerListResponse>(`/api/onboarding/joiners?status=${filter}`)
      .then((body) => {
        if (ignore) return;
        setList({ key, items: body.items });
        setSelected((current) => (body.items.some((item) => item.employeeId === current) ? current : body.items[0]?.employeeId ?? null));
      })
      .catch((err) => { if (!ignore) setError({ key, message: err instanceof ApiError ? err.message : "Could not load joiners." }); });
    return () => { ignore = true; };
  }, [filter, key]);

  const loading = list?.key !== key && error?.key !== key;
  const items = list?.key === key ? list.items : [];

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <header>
        <h1 className="text-2xl font-semibold">Onboarding</h1>
        <p className="text-sm text-muted-foreground">Check each joiner&apos;s joining form, confirm the joining to create their onboarding tasks, or cancel a no-show.</p>
      </header>
      <div className="overflow-x-auto">
        <Tabs value={filter} onValueChange={(next) => setFilter(next as Filter)}>
          <TabsList>
            {FILTERS.map((option) => <TabsTrigger key={option.value} value={option.value}>{option.label}</TabsTrigger>)}
          </TabsList>
        </Tabs>
      </div>
      {loading ? (
        <LoadingState />
      ) : error?.key === key ? (
        <ErrorState message={error.message} onRetry={refresh} />
      ) : items.length === 0 ? (
        <EmptyState icon={UserCheck} title="No joiners here" description="A joiner appears here when someone is added with a joining date ahead." />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <ul className="flex flex-col gap-2" aria-label="Joiners">
            {items.map((item) => (
              <li key={item.employeeId}>
                <button
                  type="button"
                  onClick={() => setSelected(item.employeeId)}
                  aria-current={selected === item.employeeId}
                  className="w-full rounded-xl border p-3 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=true]:border-primary aria-[current=true]:bg-muted"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{item.name}</span>
                    <StatusBadge status={item.status} label={JOINING_STATUS_LABELS[item.status]} />
                  </div>
                  <p className="text-sm text-muted-foreground">{item.code} · joins {formatDay(item.joiningDate)}</p>
                  <p className="text-xs text-muted-foreground">
                    Form {item.formVerified}/{item.formTotal} verified{item.formSubmitted ? ` · ${item.formSubmitted} to check` : ""}
                    {item.tasksTotal ? ` · tasks ${item.tasksDone}/${item.tasksTotal}` : ""}
                    {item.tasksOverdue ? ` · ${item.tasksOverdue} overdue` : ""}
                  </p>
                </button>
              </li>
            ))}
          </ul>
          {selected && <JoinerDetail key={`${selected}:${version}`} employeeId={selected} timeZone={timeZone} onChanged={refresh} />}
        </div>
      )}
    </div>
  );
}

function JoinerDetail({ employeeId, timeZone, onChanged }: { employeeId: string; timeZone: string; onChanged: () => void }) {
  const [detail, setDetail] = useState<JoinerDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [reviewing, setReviewing] = useState<JoiningFormItemView | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);

  useEffect(() => {
    let ignore = false;
    apiClient<JoinerDetailResponse>(`/api/onboarding/joiners/${employeeId}`)
      .then((body) => { if (!ignore) setDetail(body); })
      .catch((err) => { if (!ignore) setError(err instanceof ApiError ? err.message : "Could not load this joining."); });
    return () => { ignore = true; };
  }, [employeeId]);

  const act = async (path: string, body?: unknown, success?: string) => {
    setWorking(true);
    try {
      setDetail(await apiClient<JoinerDetailResponse>(`/api/onboarding/joiners/${employeeId}${path}`, { method: "POST", body }));
      if (success) toast.success(success);
      onChanged();
      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Something went wrong.");
      return false;
    } finally {
      setWorking(false);
    }
  };

  if (error) return <ErrorState message={error} />;
  if (!detail) return <LoadingState variant="cards" count={2} />;
  const { joiner } = detail;
  // The reviewed item, re-read from the latest detail so a verify or return shows at once.
  const current = reviewing ? detail.items.find((candidate) => candidate.key === reviewing.key) ?? null : null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Card className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold">{joiner.name}</h2>
            <p className="text-sm text-muted-foreground">
              {joiner.code}{joiner.designation ? ` · ${joiner.designation}` : ""}{joiner.department ? ` · ${joiner.department}` : ""} · joins {formatDay(joiner.joiningDate)}
            </p>
            <p className="text-sm text-muted-foreground">Joining form open until {formatDay(detail.formClosesOn)}.</p>
          </div>
          <StatusBadge status={joiner.status} label={JOINING_STATUS_LABELS[joiner.status]} />
        </div>
        {joiner.cancelReason && joiner.status === "cancelled" && <p className="text-sm">Cancelled: {joiner.cancelReason}</p>}
        {detail.actions.length > 0 && (
          <ul className="list-disc pl-5 text-sm" aria-label="Needs attention">
            {detail.actions.map((action) => <li key={action}>{action}</li>)}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          {detail.canConfirm && (
            <Button onClick={() => act("/confirm", undefined, "Joining confirmed")} disabled={working}>
              <UserCheck />Confirm joining
            </Button>
          )}
          {detail.canReschedule && (
            <Button variant="outline" onClick={() => setRescheduling(true)} disabled={working}>
              <CalendarClock />Move joining date
            </Button>
          )}
          {detail.canCancel && (
            <Button variant="outline" onClick={() => setCancelling(true)} disabled={working}>
              <UserX />Cancel joining
            </Button>
          )}
          <Link href={`/core-hr/employees/${joiner.employeeId}`} className={buttonVariants({ variant: "ghost" })}>Open record</Link>
        </div>
        {joiner.status !== "cancelled" && <ProbationEditor detail={detail} employeeId={employeeId} onSaved={(next) => { setDetail(next); onChanged(); }} />}
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <h3 className="font-semibold">Joining form</h3>
        <p className="text-xs text-muted-foreground">View details to review what the joiner submitted, then verify it or return it with a reason. Bank, identity numbers and dependents need their read permission too.</p>
        <ul className="flex flex-col divide-y">
          {detail.items.map((item) => (
            <li key={item.key} className="flex flex-col gap-2 py-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-sm font-medium">{item.label}</p>
                {item.status === "returned" && item.returnReason && <p className="text-xs text-muted-foreground">Returned: {item.returnReason}</p>}
                {item.status === "not_started" && <p className="text-xs text-muted-foreground">{item.hasData ? "Entered, not sent yet" : "Nothing entered yet"}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={item.status} label={JOINING_ITEM_STATUS_LABELS[item.status]} />
                <Button size="sm" variant="outline" onClick={() => setReviewing(item)} aria-label={`View details: ${item.label}`}>
                  <Eye />View details
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <h3 className="font-semibold">Onboarding tasks</h3>
        {detail.bundle ? (
          <>
            <p className="text-xs text-muted-foreground">
              {detail.bundle.templateName ? `From ${detail.bundle.templateName} v${detail.bundle.templateVersion}.` : "No template matched; no tasks were created."}
            </p>
            <TaskTable tasks={detail.bundle.tasks.map((task) => ({ key: task.id, title: task.title, owner: task.owner.label + (task.owner.fallback ? " (HR, nobody else could take it)" : ""), due: task.dueDate, status: task.overdue ? "overdue" : task.status }))} />
          </>
        ) : detail.preview?.template ? (
          <>
            <p className="text-xs text-muted-foreground">Confirming creates these from {detail.preview.template.name} v{detail.preview.template.version}:</p>
            <TaskTable tasks={detail.preview.tasks.map((task) => ({ key: task.key, title: task.title, owner: task.ownerLabel, due: task.dueDate, status: null }))} />
          </>
        ) : (
          <p className="text-sm text-muted-foreground">No onboarding template matches this joiner yet. Set one up in Settings → Onboarding.</p>
        )}
      </Card>

      {reviewing && current && (
        <JoiningItemReview
          employeeId={employeeId}
          item={current}
          blocked={current.status === "submitted" && !current.canVerify && joiner.status !== "cancelled" && blockedVerifyMessage(current.key) !== null}
          working={working}
          timeZone={timeZone}
          onVerify={() => act(`/items/${encodeURIComponent(reviewing.key)}/verify`, undefined, `${reviewing.label} verified`)}
          onReturn={(reason) => act(`/items/${encodeURIComponent(reviewing.key)}/return`, { reason }, `${reviewing.label} returned`)}
          onClose={() => setReviewing(null)}
        />
      )}
      <ReasonDialog
        open={cancelling}
        title={`Cancel ${joiner.name}'s joining`}
        description="Every open task is cancelled, the employee is closed with an exit on the joining date (did not join) and their login is disabled. Nothing is deleted."
        action="Cancel joining"
        destructive
        onClose={() => setCancelling(false)}
        onSubmit={(reason) => act("/cancel", { reason }, "Joining cancelled")}
      />
      <RescheduleDialog
        open={rescheduling}
        name={joiner.name}
        currentDate={joiner.joiningDate}
        onClose={() => setRescheduling(false)}
        onSubmit={(joiningDate, reason) => act("/reschedule", { joiningDate, reason }, "Joining date moved")}
      />
    </div>
  );
}

function TaskTable({ tasks }: { tasks: { key: string; title: string; owner: string; due: string | null; status: string | null }[] }) {
  if (tasks.length === 0) return <p className="text-sm text-muted-foreground">No tasks.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[32rem] text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr><th className="py-1 pr-2 font-medium">Task</th><th className="py-1 pr-2 font-medium">Owner</th><th className="py-1 pr-2 font-medium">Due</th><th className="py-1 font-medium">Status</th></tr>
        </thead>
        <tbody className="divide-y">
          {tasks.map((task) => (
            <tr key={task.key}>
              <td className="py-2 pr-2">{task.title}</td>
              <td className="py-2 pr-2">{task.owner}</td>
              <td className="py-2 pr-2 whitespace-nowrap">{task.due ? formatDay(task.due) : "—"}</td>
              <td className="py-2">{task.status ? <StatusBadge status={task.status} /> : <span className="text-muted-foreground">Not created yet</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ProbationEditor({ detail, employeeId, onSaved }: { detail: JoinerDetailResponse; employeeId: string; onSaved: (next: JoinerDetailResponse) => void }) {
  const [date, setDate] = useState(detail.joiner.probationEndDate ?? "");
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);
  const save = async (value: string | null) => {
    setWorking(true);
    try {
      onSaved(await apiClient<JoinerDetailResponse>(`/api/onboarding/joiners/${employeeId}/probation`, { method: "PUT", body: { probationEndDate: value, reason } }));
      toast.success("Probation end date saved");
      setReason("");
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not save.");
    } finally {
      setWorking(false);
    }
  };
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer text-sm font-medium">
        Probation end date: {detail.joiner.probationEndDate ? formatDay(detail.joiner.probationEndDate) : "not set"}
        {detail.joiner.probationEndDateManual ? " (typed by HR)" : ""}
      </summary>
      <div className="mt-3 grid gap-3 sm:grid-cols-[auto_1fr]">
        <label className="grid gap-1 text-sm">End date<Input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
        <label className="grid gap-1 text-sm">Reason<Input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="e.g. Contract says three months" /></label>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">A typed date is kept over the company&apos;s probation policy. Clear it to let the policy decide on day one.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button size="sm" onClick={() => save(date || null)} disabled={working || reason.trim().length < 3 || !date}>Save date</Button>
        {detail.joiner.probationEndDateManual && <Button size="sm" variant="outline" onClick={() => save(null)} disabled={working || reason.trim().length < 3}>Use the policy instead</Button>}
      </div>
    </details>
  );
}

/** Moves a joining date (spec 46 §7). The server refuses a date not after today, a joined person, and earlier history. */
function RescheduleDialog({ open, name, currentDate, onClose, onSubmit }: { open: boolean; name: string; currentDate: string; onClose: () => void; onSubmit: (joiningDate: string, reason: string) => Promise<boolean> }) {
  const [joiningDate, setJoiningDate] = useState("");
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);
  const ready = joiningDate !== "" && joiningDate !== currentDate && reason.trim().length >= 3;
  const submit = async () => {
    setWorking(true);
    const ok = await onSubmit(joiningDate, reason.trim());
    setWorking(false);
    if (ok) {
      setJoiningDate("");
      setReason("");
      onClose();
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move {name}&apos;s joining date</DialogTitle>
          <DialogDescription>
            Currently {formatDay(currentDate)}. The login and record stay the same; open task due dates move by the same number of days, and completed tasks keep theirs.
          </DialogDescription>
        </DialogHeader>
        <label className="grid gap-1 text-sm">
          New joining date
          <Input type="date" value={joiningDate} onChange={(event) => setJoiningDate(event.target.value)} />
        </label>
        <label className="grid gap-1 text-sm">
          Reason
          <Textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Back</Button>
          <Button onClick={submit} disabled={working || !ready}>Move joining date</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReasonDialog({ open, title, description, action, destructive = false, onClose, onSubmit }: { open: boolean; title: string; description: string; action: string; destructive?: boolean; onClose: () => void; onSubmit: (reason: string) => Promise<boolean> }) {
  const [reason, setReason] = useState("");
  const [working, setWorking] = useState(false);
  const submit = async () => {
    setWorking(true);
    const ok = await onSubmit(reason.trim());
    setWorking(false);
    if (ok) {
      setReason("");
      onClose();
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <label className="grid gap-1 text-sm">
          Reason
          <Textarea value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Back</Button>
          <Button variant={destructive ? "destructive" : "default"} onClick={submit} disabled={working || reason.trim().length < 3}>{action}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

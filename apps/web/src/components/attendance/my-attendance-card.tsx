"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Clock3 } from "lucide-react";
import { apiClient, ApiError } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { attendanceDisplay, clockInNotYetOpen, momentLabel, offlineConflictOutcome, readUnrecordedPunches, unrecordedPunchesKey, type Lifecycle, type LiveAttendance, type PunchTiming, type Tone, type UnrecordedPunch } from "@/lib/attendance-display";

type Kind = "in" | "out" | "break_start" | "break_end";
type AttendanceView = {
  date: string; zone: string; shift: { name: string; startAt: string | null; endAt: string | null } | null;
  breakMode: string; webPunchEnabled: boolean; nextAction: Kind; provisional: true;
  location?: { eligible: boolean; needsAcknowledgement: boolean; notice: { version: number; text: string } | null; retentionDays: number | null };
  result: { status: string; workedMinutes: number; breakMinutes: number; lateMinutes: number; explanation: { primary: string; detail: string[] } };
  punches: { id: string; kind: string; punchedAt: string; reviewFlags: string[]; automatic?: boolean }[];
  live?: LiveAttendance;
  /** One Clock In and one Clock Out per attendance workday (absent only in a replay stored before it existed). */
  lifecycle?: Lifecycle;
  timing?: PunchTiming;
  autoClockOut?: { scheduledAt: string; executedAt: string } | null;
};
type Pending = { kind: Kind; idempotencyKey: string; capturedAt: string; sessionId: string };
type Sessions = { items: { id: string; current: boolean }[] };
const currentSession = async () => (await apiClient<Sessions>("/api/auth/sessions")).items.find((item) => item.current)?.id ?? null;

const TONE: Record<Tone, string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-destructive",
  neutral: "bg-muted text-muted-foreground",
};
// A browser-level failure ("Failed to fetch") says nothing to an employee; API errors keep their own message.
const OFFLINE_MESSAGE = "Attendance could not be loaded. Check your connection and try again.";
const label: Record<Kind, string> = { in: "Clock In", out: "Clock Out", break_start: "Start Break", break_end: "End Break" };
const formatTime = (time: string | null, zone: string) => time ? new Intl.DateTimeFormat(undefined, { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(new Date(time)) : "—";
// The automatic clock-out is not a departure: it is left out, so its time is never shown as worked time.
const elapsed = (all: AttendanceView["punches"], now: Date) => {
  const punches = all.filter((punch) => !punch.automatic);
  let workStart: number | null = null; let breakStart: number | null = null; let work = 0; let breaks = 0;
  for (const punch of punches) {
    const at = Date.parse(punch.punchedAt);
    if (punch.kind === "in" && workStart === null) workStart = at;
    if (punch.kind === "break_start" && workStart !== null) { work += Math.max(0, at - workStart); workStart = null; breakStart = at; }
    if (punch.kind === "break_end" && breakStart !== null) { breaks += Math.max(0, at - breakStart); breakStart = null; workStart = at; }
    if (punch.kind === "out") { if (workStart !== null) work += Math.max(0, at - workStart); if (breakStart !== null) breaks += Math.max(0, at - breakStart); workStart = null; breakStart = null; }
  }
  if (workStart !== null) work += Math.max(0, now.getTime() - workStart);
  if (breakStart !== null) breaks += Math.max(0, now.getTime() - breakStart);
  return { workMinutes: Math.floor(work / 60_000), breakMinutes: Math.floor(breaks / 60_000) };
};

/**
 * Clock-in controls appear only when the person holds attendance:check-in AND the policy allows web punches. Otherwise the
 * card still shows the person's own attendance: turning web clock-in off never removes history.
 */
export function MyAttendanceCard({ tenantId, employeeId, canClockIn, compact = false }: { tenantId: string; employeeId: string; canClockIn: boolean; compact?: boolean }) {
  const key = `attendance-pending:${tenantId}:${employeeId}`;
  const cacheKey = `attendance-view:${tenantId}:${employeeId}`;
  const [view, setView] = useState<AttendanceView | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [online, setOnline] = useState(true);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState<Date | null>(null);
  const [noticeAccepted, setNoticeAccepted] = useState(false);
  const [confirmOut, setConfirmOut] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [unrecorded, setUnrecorded] = useState<UnrecordedPunch[]>([]);
  const unrecordedKey = unrecordedPunchesKey(tenantId, employeeId);

  useEffect(() => {
    queueMicrotask(() => setCurrentTime(new Date()));
    const timer = window.setInterval(() => setCurrentTime(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [result, activeSession] = await Promise.all([apiClient<AttendanceView>("/api/attendance/me"), currentSession()]);
      setView(result); setSessionId(activeSession);
      localStorage.setItem(cacheKey, JSON.stringify({ view: result, sessionId: activeSession }));
      setError(null);
    }
    catch (cause) { setError(cause instanceof ApiError ? cause.message : OFFLINE_MESSAGE); }
  }, [cacheKey]);

  useEffect(() => {
    queueMicrotask(() => {
      setOnline(navigator.onLine);
      try { setPending(JSON.parse(localStorage.getItem(key) ?? "[]") as Pending[]); } catch { setPending([]); }
      setUnrecorded(readUnrecordedPunches(localStorage.getItem(unrecordedKey)));
      if (!navigator.onLine) {
        try { const cached = JSON.parse(localStorage.getItem(cacheKey) ?? "null") as { view: AttendanceView; sessionId: string } | null; if (cached) { setView(cached.view); setSessionId(cached.sessionId); } } catch { /* Keep the pending queue available for later retry. */ }
      }
    });
    queueMicrotask(() => void refresh());
    const onOnline = () => { setError(null); setOnline(true); void refresh(); };
    const onOffline = () => setOnline(false);
    const onStorage = (event: StorageEvent) => { if (event.key === key) { try { setPending(JSON.parse(event.newValue ?? "[]") as Pending[]); } catch { setPending([]); } void refresh(); } };
    window.addEventListener("online", onOnline); window.addEventListener("offline", onOffline);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener("online", onOnline); window.removeEventListener("offline", onOffline); window.removeEventListener("storage", onStorage); };
  }, [key, cacheKey, unrecordedKey, refresh]);

  const changeQueue = useCallback(async (change: (items: Pending[]) => Pending[]) => {
    const apply = () => {
      let current: Pending[] = [];
      try { current = JSON.parse(localStorage.getItem(key) ?? "[]") as Pending[]; } catch { /* Keep the original storage value until the user can review it. */ }
      const next = change(current);
      localStorage.setItem(key, JSON.stringify(next)); setPending(next);
    };
    if (navigator.locks) await navigator.locks.request(`attendance:${key}`, apply);
    else apply();
  }, [key]);
  // Offline punches the server refused that may be the only record of a real time: kept until the employee dismisses them.
  const changeUnrecorded = useCallback(async (change: (items: UnrecordedPunch[]) => UnrecordedPunch[]) => {
    const apply = () => {
      const next = change(readUnrecordedPunches(localStorage.getItem(unrecordedKey)));
      localStorage.setItem(unrecordedKey, JSON.stringify(next)); setUnrecorded(next);
    };
    if (navigator.locks) await navigator.locks.request(`attendance:${unrecordedKey}`, apply);
    else apply();
  }, [unrecordedKey]);
  const sync = useCallback(async () => {
    if (!navigator.onLine || busy || pending.length === 0) return;
    setBusy(true);
    try {
      // A fresh session read prevents a queued punch from crossing an account or tenant switch.
      const session = await apiClient<{ user: { tenantId: string | null; employeeId: string | null } }>("/api/auth/me");
      if (session.user.tenantId !== tenantId || session.user.employeeId !== employeeId) { setError("Pending punches belong to another employee or company. They were kept for review."); return; }
      const activeSession = await currentSession();
      if (!activeSession || pending.some((item) => item.sessionId !== activeSession)) { setError("Pending punches belong to a different sign-in session. Please contact HR for regularization."); return; }
      const remaining = [...pending];
      const notes: string[] = [];
      while (remaining.length) {
        const item = remaining[0]!;
        try {
          await apiClient("/api/attendance/punches", { method: "POST", body: item });
          remaining.shift();
          await changeQueue((items) => items.filter((queued) => queued.idempotencyKey !== item.idempotencyKey));
        } catch (cause) {
          // A 409 is the server's final answer, so the punch leaves the queue (it would block it for good). Only a punch whose
          // action is already recorded is let go; any other is kept on this device, with its time, for a correction request.
          if (cause instanceof ApiError && cause.status === 409) {
            remaining.shift();
            const reason = cause.details?.reason;
            const outcome = offlineConflictOutcome(item.kind, reason);
            const when = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(item.capturedAt));
            // Kept first, then removed from the queue: an interruption in between leaves it queued, never lost.
            if (outcome === "keep") await changeUnrecorded((items) => [...items.filter((kept) => kept.idempotencyKey !== item.idempotencyKey),
              { kind: item.kind, capturedAt: item.capturedAt, idempotencyKey: item.idempotencyKey, message: cause.message, reason: typeof reason === "string" ? reason : null }]);
            await changeQueue((items) => items.filter((queued) => queued.idempotencyKey !== item.idempotencyKey));
            notes.push(outcome === "duplicate" ? `${label[item.kind]} saved offline at ${when} was already recorded.`
              : outcome === "completed" ? `${label[item.kind]} saved offline at ${when} was not added: attendance for that day was already completed.`
                : `${label[item.kind]} saved offline at ${when} was not recorded. It is kept below so you can request a correction.`);
            continue;
          }
          setError(cause instanceof ApiError ? cause.message : "The pending punch could not be sent yet. It stays saved on this device.");
          break;
        }
      }
      if (notes.length) setSyncNotice(notes.join(" "));
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Your session expired. Pending punches were kept for review.");
    } finally { setBusy(false); }
  }, [busy, pending, employeeId, tenantId, refresh, changeQueue, changeUnrecorded]);

  useEffect(() => { if (online && pending.length && !busy && !error) queueMicrotask(() => void sync()); }, [online, pending.length, busy, error, sync]);

  const punch = async (kind: Kind) => {
    if (!sessionId) { setError("Attendance is not ready. Connect to the internet and try again."); return; }
    if (view?.location?.eligible && view.location.needsAcknowledgement) { setError("Read and acknowledge the location notice before location can be used. You can still clock in without location if it is unavailable."); }
    const item: Pending = { kind, idempotencyKey: crypto.randomUUID(), capturedAt: new Date().toISOString(), sessionId };
    if (!navigator.onLine) { await changeQueue((items) => [...items, item].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))); return; }
    setBusy(true); setError(null); setSuccess(null);
    try {
      let location: { latitude: number; longitude: number; accuracyMeters: number } | undefined;
      if (view?.location?.eligible && !view.location.needsAcknowledgement) {
        location = await new Promise((resolve) => {
          if (!navigator.geolocation) { resolve(undefined); return; }
          navigator.geolocation.getCurrentPosition(({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude, accuracyMeters: coords.accuracy }),
            () => resolve(undefined), { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
        });
      }
      const result = await apiClient<AttendanceView>("/api/attendance/punches", { method: "POST", body: { kind, idempotencyKey: item.idempotencyKey, ...(location ? { location } : {}) } });
      setView(result);
      const saved = kind === "in" ? [...result.punches].reverse().find((p) => p.kind === "in") : kind === "out" ? [...result.punches].reverse().find((p) => p.kind === "out") : null;
      setSuccess(kind === "in" ? `Clocked in at ${formatTime(saved?.punchedAt ?? null, result.zone)}.`
        : kind === "out" ? `Clocked out at ${formatTime(saved?.punchedAt ?? null, result.zone)}. Attendance completed for today.`
          : kind === "break_start" ? "Break started." : "Break ended.");
      if (!result.live) void refresh();
    } catch (cause) {
      if (!(cause instanceof ApiError) || cause.status >= 500 || cause.status === 429) await changeQueue((items) => [...items, item].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt)));
      else setError(cause instanceof Error ? cause.message : "The punch could not be recorded");
    } finally { setBusy(false); }
  };

  if (!view) return <div className="rounded-xl border p-6"><p>{error ?? "Loading attendance…"}</p>{error && <Button variant="outline" onClick={() => void refresh()} className="mt-3">Try again</Button>}</div>;
  const action = pending.reduce<Kind>((next, item) => {
    if (item.kind === "in" || item.kind === "break_end") return "out";
    if (item.kind === "break_start") return "break_end";
    return "in";
  }, view.nextAction);
  const display = attendanceDisplay(view, pending);
  const lifecycle: Lifecycle = view.lifecycle ?? (view.nextAction === "in" ? (view.punches.some((p) => p.kind === "in") ? "completed" : "not_clocked_in") : "clocked_in");
  // With queued offline punches the device's own sequence decides; otherwise the server's lifecycle does.
  const dayClosed = pending.length === 0 && (lifecycle === "completed" || lifecycle === "auto_clocked_out");
  const notYetOpen = pending.length === 0 && action === "in" && clockInNotYetOpen(view.timing, currentTime);
  const reference = currentTime ?? new Date();
  const opensAt = view.timing?.clockInOpensAt ?? null;
  const autoOutAt = view.timing?.autoClockOutAt ?? null;
  const autoClosed = lifecycle === "auto_clocked_out";
  const clockOutPunch = [...view.punches].reverse().find((p) => p.kind === "out");
  const duration = currentTime ? elapsed(view.punches, currentTime) : { workMinutes: view.result.workedMinutes, breakMinutes: view.result.breakMinutes };
  return <section className="min-w-0 space-y-4" aria-label="My attendance">
    {view.location?.eligible && view.location.needsAcknowledgement && view.location.notice && <div className="rounded-xl border border-primary/30 p-4 text-sm" role="region" aria-label="Attendance location privacy notice">
      <h2 className="font-semibold">Location at clock in and out</h2>
      <p className="mt-2 whitespace-pre-wrap">{view.location.notice.text}</p>
      <p className="mt-2">Location is read once when you punch, retained for {view.location.retentionDays} days, and visible to you and authorized HR. It is not tracked continuously. A location exception does not reject your punch.</p>
      <label className="mt-3 flex items-start gap-2"><input type="checkbox" checked={noticeAccepted} onChange={(event) => setNoticeAccepted(event.target.checked)} />I have read this notice.</label>
      <Button className="mt-3" disabled={!noticeAccepted || busy} onClick={async () => {
        try { await apiClient("/api/attendance/me/location-notice/acknowledge", { method: "POST", body: { version: view.location!.notice!.version } }); await refresh(); }
        catch (cause) { setError(cause instanceof Error ? cause.message : "The notice could not be acknowledged."); }
      }}>Acknowledge notice</Button>
    </div>}
    <div className="rounded-xl border bg-card p-5 text-center shadow-sm transition-shadow duration-300 hover:shadow-md sm:p-7">
      {compact && <h2 className="mb-3 text-base font-semibold">Today&apos;s Attendance</h2>}
      <Clock3 className="mx-auto mb-3 size-7 text-primary" aria-hidden="true" />
      <p className="text-sm text-muted-foreground">{currentTime ? new Intl.DateTimeFormat(undefined, { timeZone: view.zone, weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(currentTime) : "—"}</p>
      <p className="mb-2 text-3xl font-semibold tabular-nums" aria-label="Current company time">{currentTime ? new Intl.DateTimeFormat(undefined, { timeZone: view.zone, hour: "numeric", minute: "2-digit", second: "2-digit" }).format(currentTime) : "--:--:--"}</p>
      <h2 className="text-lg font-semibold">{view.shift?.name ?? "No shift assigned"}</h2>
      <p className="text-sm text-muted-foreground">{formatTime(view.shift?.startAt ?? null, view.zone)} – {view.shift?.endAt ? momentLabel(view.shift.endAt, view.zone, view.shift.startAt ? new Date(view.shift.startAt) : reference) : "—"}</p>
      {(opensAt || autoOutAt) && <dl className="mx-auto mt-2 flex max-w-sm flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {opensAt && <div className="flex gap-1"><dt>Clock In opens</dt><dd className="font-medium text-foreground tabular-nums">{momentLabel(opensAt, view.zone, reference)}</dd></div>}
        {autoOutAt && <div className="flex gap-1"><dt>Automatic Clock Out</dt><dd className="font-medium text-foreground tabular-nums">{momentLabel(autoOutAt, view.zone, reference)}</dd></div>}
      </dl>}
      {canClockIn && view.webPunchEnabled
        ? <div className="mt-5 flex flex-wrap justify-center gap-2">
          {dayClosed
            ? <p className="text-sm font-medium text-muted-foreground">{autoClosed ? "No further punches today. HR will review this attendance." : "Attendance completed for today. You can clock in again on your next working day."}</p>
            : <>
              <Button disabled={busy || notYetOpen || (online && pending.length > 0)} onClick={() => { if (action === "out") setConfirmOut(true); else void punch(action); }}>{busy ? "Saving…" : label[action]}</Button>
              {view.breakMode === "tracked" && action === "out" && <Button variant="outline" disabled={busy || (online && pending.length > 0)} onClick={() => void punch("break_start")}>Start Break</Button>}
            </>}
        </div>
        : <p className="mt-5 text-sm text-muted-foreground">{canClockIn
          ? "Web clock-in is turned off by your attendance policy. Your attendance history is still available."
          : "Clock-in is not available to your account. Your attendance history is still available."}</p>}
      {canClockIn && view.webPunchEnabled && notYetOpen && opensAt && <p className="mt-2 text-sm text-muted-foreground">Clock In becomes available at {momentLabel(opensAt, view.zone, reference)}.</p>}
      <div className="mt-5" role="status" aria-live="polite">
        <p className="text-lg font-semibold">{display.activityLabel}</p>
        <p className="mt-1 flex flex-wrap items-center justify-center gap-2">
          {display.stateLabel && <span className={`rounded-full px-2.5 py-0.5 text-sm font-medium ${TONE[display.tone]}`}>{display.stateLabel}</span>}
          {!display.pendingSync && <span className="text-xs text-muted-foreground">Provisional</span>}
        </p>
        {display.explanation && !display.attention && !autoClosed && <p className="mt-2 text-sm text-muted-foreground">{display.explanation}</p>}
      </div>
    </div>
    {autoClosed && pending.length === 0 && <div role="status" className="rounded-lg border border-warning/30 bg-warning-soft p-3 text-sm">
      <p className="font-semibold">Automatically Clocked Out · Pending Review</p>
      <p className="mt-1">{display.explanation}</p>
      <Link href="/ess/attendance" className="mt-2 inline-block font-medium text-primary underline-offset-4 hover:underline">Open Attendance History to request a correction</Link>
    </div>}
    {success && !error && <p role="status" className="text-sm text-success">{success}</p>}
    {display.attention && <div role="alert" className="rounded-lg border border-destructive/30 bg-danger-soft p-3 text-sm"><p className="font-semibold text-destructive">Missing Clock Out</p><p className="mt-1">{display.explanation}</p></div>}
    {display.reviewReasons.length > 0 && !autoClosed && <div className="rounded-lg border bg-warning-soft p-3 text-sm"><p className="font-semibold">Review Required</p><ul className="mt-1 space-y-0.5">{display.reviewReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></div>}
    {pending.length > 0 && <div className="rounded-lg border bg-warning-soft p-3 text-sm">{pending.length} punch{pending.length === 1 ? "" : "es"} Pending Sync. Attendance is recorded only after the server accepts it. {online && <Button variant="outline" size="sm" disabled={busy} onClick={() => void sync()} className="ml-2">Retry sync</Button>}</div>}
    {syncNotice && <p role="status" className="text-sm text-muted-foreground">{syncNotice}</p>}
    {unrecorded.length > 0 && <div role="region" aria-label="Offline punches not recorded" className="rounded-lg border border-warning/30 bg-warning-soft p-3 text-sm">
      <p className="font-semibold">Not recorded · kept on this device</p>
      <p className="mt-1 text-muted-foreground">These punches were saved offline but the server did not record them. Use the times below to request a correction.</p>
      <ul className="mt-2 space-y-2">{unrecorded.map((item) => <li key={item.idempotencyKey} className="flex flex-wrap items-start justify-between gap-2 rounded-md border bg-background p-2">
        <div className="min-w-0"><p className="font-medium">{label[item.kind]} · <time dateTime={item.capturedAt}>{new Intl.DateTimeFormat(undefined, { timeZone: view.zone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(item.capturedAt))}</time></p><p className="text-muted-foreground">{item.message}</p></div>
        <Button variant="ghost" size="sm" onClick={() => void changeUnrecorded((items) => items.filter((kept) => kept.idempotencyKey !== item.idempotencyKey))}>Dismiss</Button>
      </li>)}</ul>
      <Link href="/ess/attendance" className="mt-2 inline-block font-medium text-primary underline-offset-4 hover:underline">Open Attendance History to request a correction</Link>
    </div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
      <div className="rounded-lg border p-3"><p className="text-muted-foreground">Clock In</p><strong>{formatTime(view.punches.find((p) => p.kind === "in")?.punchedAt ?? null, view.zone)}</strong></div>
      <div className="rounded-lg border p-3"><p className="text-muted-foreground">Clock Out</p><strong>{formatTime(clockOutPunch?.punchedAt ?? null, view.zone)}</strong>{clockOutPunch?.automatic && <p className="text-xs text-muted-foreground">Automatic · not confirmed</p>}</div>
      <div className="col-span-2 rounded-lg border p-3 sm:col-span-1"><p className="text-muted-foreground">Working Hours</p><strong>{autoClosed ? "Pending review" : `${Math.floor(duration.workMinutes / 60)}h ${duration.workMinutes % 60}m`}</strong>{view.breakMode === "tracked" && <p className="text-xs text-muted-foreground">Break: {Math.floor(duration.breakMinutes / 60)}h {duration.breakMinutes % 60}m</p>}</div>
    </div>
    {!compact && <div><h3 className="font-semibold">Today&apos;s Activity</h3>{view.punches.length ? <ol className="mt-2 space-y-2">{view.punches.map((p) => <li key={p.id} className="flex justify-between gap-3 rounded-lg border p-3 text-sm"><span>{p.automatic ? "Automatic Clock Out" : label[p.kind as Kind] ?? p.kind}{p.reviewFlags.length > 0 && <span className="ml-2 text-warning">Review Required</span>}</span><time dateTime={p.punchedAt}>{formatTime(p.punchedAt, view.zone)}</time></li>)}</ol> : <p className="mt-2 text-sm text-muted-foreground">No attendance recorded today.</p>}</div>}
    <Dialog open={confirmOut} onOpenChange={setConfirmOut}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Clock out now?</DialogTitle>
          <DialogDescription>This completes your attendance for today. You cannot clock in or out again for this attendance day.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirmOut(false)}>Cancel</Button>
          <Button disabled={busy} onClick={() => { setConfirmOut(false); void punch("out"); }}>Clock Out</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {compact && <Link href="/attendance/my" className="text-sm font-medium text-primary underline">View Attendance</Link>}
  </section>;
}

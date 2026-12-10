"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  Activity, CalendarCheck, CalendarClock, ChevronLeft, ChevronRight, CircleCheck, CircleDashed, Clock, Coffee, Flag, Hourglass,
  Info, Lock, PartyPopper, Pencil, Timer, TriangleAlert, Umbrella, UserX, type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiClient, uploadToStorage } from "@/lib/api-client";
import { pendingPunchesKey, provisionalDayLabel, readPendingPunches, type CalendarContext, type PendingPunch, type ProvisionalDay } from "@/lib/attendance-display";
import { cn } from "@/lib/utils";

type Day = { id: string; date: string; status: string; firstInAt: string | null; lastOutAt: string | null; netMinutes: number | null;
  breakMinutes: number | null; lateMinutes: number | null; earlyExitMinutes: number | null; flags: string[]; corrected: boolean;
  correctionReason: string | null; payableFraction: number; explanation: { primary?: string; detail?: string[] } | null;
  policyVersionId: string | null; shiftVersionId: string | null };
type Punch = { id: string; at: string; direction: string; flags: string[]; location?: { latitude: number; longitude: number; accuracyMeters: number };
  automatic?: boolean; closure?: { scheduledAt: string; executedAt: string } };
type Regularization = { id: string; date: string; kind: string; status: string; approvalRequestId: string | null };
type ErrorReport = { id: string; date: string; status: string; reason: string; resolutionReason: string | null };

const pad = (value: number) => String(value).padStart(2, "0");
const monthRange = (value: string) => { const [year, month] = value.split("-").map(Number); const start = `${year}-${pad(month)}-01`;
  const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10); return { start, end }; };
const shiftMonth = (value: string, delta: number) => { const [year, month] = value.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1 + delta, 1)); return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}`; };
const MONTH_NAMES = Array.from({ length: 12 }, (_, index) => new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" })
  .format(new Date(Date.UTC(2000, index, 1))));
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const label = (value: string) => value.replaceAll("_", " ");
const durationLabel = (minutes: number | null) => minutes === null ? "—" : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
const minutesLabel = (minutes: number | null) => minutes === null ? "—" : minutes === 0 ? "None" : `${minutes} min`;
const clockLabel = (iso: string | null, zone?: string) => iso ? new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: zone }).format(new Date(iso)) : "—";
const dateLabel = (date: string) => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
  .format(new Date(`${date}T00:00:00Z`));
const weekdayShort = (date: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
const PUNCH_LABEL: Record<string, string> = { in: "Clock in", out: "Clock out", break_start: "Break start", break_end: "Break end", unknown: "Unrecognised" };
const punchLabel = (punch: { direction: string; automatic?: boolean }) => punch.automatic ? "Automatic clock out" : PUNCH_LABEL[punch.direction] ?? label(punch.direction);

// Presentation only: the statuses and flags are the canonical attendance vocabulary, the colours are a view of them.
type Tone = "success" | "late" | "half" | "danger" | "leave" | "holiday" | "grey" | "neutral" | "upcoming" | "provisional" | "primary";
type Presentation = { label: string; tone: Tone; icon: LucideIcon };

const TONE_CLASS: Record<Tone, string> = {
  success: "bg-success-soft text-success",
  late: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  half: "bg-orange-100 text-orange-800 dark:bg-orange-500/15 dark:text-orange-300",
  danger: "bg-danger-soft text-destructive",
  leave: "bg-info-soft text-info",
  holiday: "bg-purple-100 text-purple-800 dark:bg-purple-500/15 dark:text-purple-300",
  grey: "bg-muted text-muted-foreground",
  neutral: "bg-muted/60 text-muted-foreground",
  upcoming: "border border-dashed border-muted-foreground/40 bg-transparent text-muted-foreground",
  provisional: "bg-teal-100 text-teal-800 dark:bg-teal-500/15 dark:text-teal-300",
  primary: "bg-primary/10 text-primary",
};
const DOT_CLASS: Record<Tone, string> = {
  success: "bg-success", late: "bg-amber-500", half: "bg-orange-500", danger: "bg-destructive", leave: "bg-info", holiday: "bg-purple-500",
  grey: "bg-muted-foreground", neutral: "bg-muted-foreground/40", upcoming: "border border-dashed border-muted-foreground/60",
  provisional: "bg-teal-500", primary: "bg-primary",
};
const PILL = "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium leading-none whitespace-nowrap";

const OUTCOME: Record<string, Presentation> = {
  present: { label: "Present", tone: "success", icon: CircleCheck },
  corrected: { label: "Corrected", tone: "success", icon: CircleCheck },
  late: { label: "Late", tone: "late", icon: Clock },
  half_day: { label: "Half day", tone: "half", icon: Timer },
  absent: { label: "Absent", tone: "danger", icon: UserX },
  missing_punch: { label: "Missing punch", tone: "danger", icon: TriangleAlert },
  on_leave: { label: "On leave", tone: "leave", icon: Umbrella },
  leave: { label: "On leave", tone: "leave", icon: Umbrella },
  holiday: { label: "Holiday", tone: "holiday", icon: PartyPopper },
  weekly_off: { label: "Weekly off", tone: "grey", icon: Coffee },
};
const outcomeFor = (status: string): Presentation => OUTCOME[status] ?? { label: label(status), tone: "neutral", icon: CircleDashed };

type DateKind = "outcome" | "provisional" | "today" | "pending" | "upcoming" | "before" | "unknown";
type DateState = { kind: DateKind; presentation: Presentation; detail: string | null; saved?: ProvisionalDay };
type Context = { calendar: CalendarContext | null; provisional: ReadonlyMap<string, ProvisionalDay>; pendingByDate: ReadonlyMap<string, number> };

// A saved day's processing state; never an attendance status (the day is not finalized).
const PROVISIONAL_LOOK: Record<string, Pick<Presentation, "tone" | "icon">> = {
  in_progress: { tone: "provisional", icon: Activity },
  pending_processing: { tone: "neutral", icon: Hourglass },
  processing_blocked: { tone: "late", icon: TriangleAlert },
  auto_clocked_out: { tone: "late", icon: TriangleAlert },
  pending_sync: { tone: "upcoming", icon: CircleDashed },
};

/** The state of one calendar date. Only a processed day carries an outcome; everything else says why it has none. */
function dateState(date: string, day: Day | undefined, { calendar, provisional, pendingByDate }: Context): DateState {
  if (day) {
    // The system closed the session: the departure time is unknown until HR reviews it or a correction is approved.
    if (day.flags.includes("auto_clock_out") && !day.corrected) return { kind: "outcome", presentation: { label: "Auto clocked out", tone: "late", icon: TriangleAlert }, detail: "Pending review" };
    return { kind: "outcome", presentation: outcomeFor(day.status), detail: day.flags.includes("regularization_approved") ? "Regularized" : null };
  }
  if (!calendar) return { kind: "unknown", presentation: { label: "Not processed", tone: "neutral", icon: CircleDashed }, detail: null };
  // Punches the server saved (or the device still queues) are shown before any "why there is nothing" label.
  const saved = provisional.get(date);
  const reading = provisionalDayLabel(saved, pendingByDate.get(date) ?? 0);
  if (reading) return { kind: "provisional", presentation: { label: reading.label, ...PROVISIONAL_LOOK[reading.state]! }, detail: reading.detail, saved };
  if (calendar.joinedOn && date < calendar.joinedOn) return { kind: "before", presentation: { label: "Before joining", tone: "neutral", icon: CircleDashed }, detail: null };
  if (date > calendar.today) return { kind: "upcoming", presentation: { label: "Upcoming", tone: "upcoming", icon: CalendarClock }, detail: null };
  // Provisional, never absent: no punches yet is not an absence until the day is processed.
  if (date === calendar.today) return { kind: "today", presentation: { label: "Provisional", tone: "provisional", icon: Activity }, detail: "No punches yet" };
  return { kind: "pending", presentation: { label: "Pending processing", tone: "neutral", icon: Hourglass }, detail: null };
}

/** The company-calendar date of an instant (the device queue stores instants). */
const dateInZone = (iso: string, zone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

function StatePill({ presentation }: { presentation: Presentation }) {
  const Icon = presentation.icon;
  return <span className={cn(PILL, TONE_CLASS[presentation.tone])}><Icon className="size-3" aria-hidden />{presentation.label}</span>;
}

function FlagList({ flags, limit = 2 }: { flags: string[]; limit?: number }) {
  if (flags.length === 0) return null;
  return <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
    {[...new Set(flags)].slice(0, limit).map((flag) => <span key={flag} className="inline-flex items-center gap-0.5 text-[11px] text-amber-700 dark:text-amber-400"><Flag className="size-2.5" aria-hidden />{label(flag)}</span>)}
    {flags.length > limit && <span className="text-[11px] text-muted-foreground">+{flags.length - limit} more</span>}
  </span>;
}

type CellProps = { date: string; day: Day | undefined; state: DateState; zone?: string; today: boolean; onOpen: (day: Day) => void };

/** Clock in – clock out · net hours, from the processed day or, before processing, from the saved punches. */
function TimesLine({ day, saved, zone, className }: { day: Day | undefined; saved: ProvisionalDay | undefined; zone?: string; className: string }) {
  const times = day ?? saved;
  if (!times) return null;
  // Closed by the system and not processed yet: the departure is unknown, so no hours are claimed.
  const auto = !day && saved?.reviewRequired;
  return <span className={className}>{clockLabel(times.firstInAt, zone)} – {auto ? "auto" : <>{clockLabel(times.lastOutAt, zone)} · {durationLabel(times.netMinutes)}</>}
    {!day && saved?.shift && <span className="block truncate">{saved.shift.name}</span>}</span>;
}

function CalendarCell({ date, day, state, zone, today, onOpen }: CellProps) {
  const body = <>
    <span className="flex items-center justify-between gap-1">
      <span className={cn("inline-flex size-6 items-center justify-center rounded-full text-xs font-medium tabular-nums", today && "bg-primary text-primary-foreground")}>{Number(date.slice(8))}</span>
      {day?.corrected && <span className={cn(PILL, TONE_CLASS.grey)}><Pencil className="size-2.5" aria-hidden />Corrected</span>}
    </span>
    <StatePill presentation={state.presentation} />
    <TimesLine day={day} saved={state.saved} zone={zone} className="text-[11px] tabular-nums text-muted-foreground" />
    {state.detail && <span className="text-[11px] text-muted-foreground">{state.detail}</span>}
    {day && <FlagList flags={day.flags} />}
  </>;
  const base = cn("flex min-h-24 flex-col items-start gap-1 bg-card p-1.5 text-left", today && "bg-primary/5", state.kind === "before" && "text-muted-foreground/60");
  if (!day) return <div className={base} aria-label={`${dateLabel(date)}, ${state.presentation.label}`}>{body}</div>;
  return <button type="button" className={cn(base, "transition-colors hover:bg-muted/60 focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring")}
    aria-label={`${dateLabel(date)}, ${state.presentation.label}. Open details`} onClick={() => onOpen(day)}>{body}</button>;
}

function DayRow({ date, day, state, zone, today, onOpen }: CellProps) {
  const inner = <>
    <span className={cn("flex w-11 shrink-0 flex-col items-center rounded-md border py-1 leading-tight", today && "border-primary text-primary")}>
      <span className="text-[10px] uppercase text-muted-foreground">{weekdayShort(date)}</span>
      <span className="text-base font-semibold tabular-nums">{Number(date.slice(8))}</span>
    </span>
    <span className="min-w-0 flex-1 space-y-1">
      <span className="flex flex-wrap items-center gap-1">
        <StatePill presentation={state.presentation} />
        {day?.corrected && <span className={cn(PILL, TONE_CLASS.grey)}>Corrected</span>}
        {state.detail && <span className="text-[11px] text-muted-foreground">{state.detail}</span>}
      </span>
      <TimesLine day={day} saved={state.saved} zone={zone} className="block text-xs tabular-nums text-muted-foreground" />
      {day && <FlagList flags={day.flags} />}
    </span>
    {day && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
  </>;
  const base = cn("flex items-center gap-3 rounded-lg border bg-card p-2.5", today && "border-primary/40", state.kind === "before" && "opacity-60");
  if (!day) return <div className={base} aria-label={`${dateLabel(date)}, ${state.presentation.label}`}>{inner}</div>;
  return <button type="button" className={cn(base, "text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring")}
    aria-label={`${dateLabel(date)}, ${state.presentation.label}. Open details`} onClick={() => onOpen(day)}>{inner}</button>;
}

const SUMMARY_TONE: Record<string, Tone> = { present: "success", late: "late", halfDay: "half", absent: "danger", onLeave: "leave", holidays: "holiday",
  weeklyOffs: "grey", payableDays: "primary", attention: "late" };

export function EmployeeAttendancePage({ tenantId, employeeId, canRegularize }: { tenantId: string; employeeId: string; canRegularize: boolean }) {
  const browserToday = new Date().toISOString().slice(0, 10);
  const [month, setMonth] = useState(() => browserToday.slice(0, 7));
  // Until the user picks a month, the first view follows the company's date (from the server), not the browser's.
  const userPickedMonth = useRef(false);
  const [days, setDays] = useState<Day[] | null>(null); const [loading, setLoading] = useState(false);
  const [calendar, setCalendar] = useState<CalendarContext | null>(null);
  // Saved punches not processed yet (server), and punches still queued on this device (never server-confirmed).
  const [provisional, setProvisional] = useState<ReadonlyMap<string, ProvisionalDay>>(new Map());
  const [pendingPunches, setPendingPunches] = useState<PendingPunch[]>([]);
  const [selected, setSelected] = useState<Day | null>(null); const [punches, setPunches] = useState<Punch[] | null>(null);
  const [branchZone, setBranchZone] = useState<string | null>(null); const [locked, setLocked] = useState(false);
  const [regularizations, setRegularizations] = useState<Regularization[]>([]);
  const [errorReports, setErrorReports] = useState<ErrorReport[]>([]);
  const [showErrorForm, setShowErrorForm] = useState(false); const [errorReason, setErrorReason] = useState("");
  const [showRegularize, setShowRegularize] = useState(false);
  const [kind, setKind] = useState("missing_out"); const [requestedInAt, setRequestedInAt] = useState(""); const [requestedOutAt, setRequestedOutAt] = useState("");
  const [reason, setReason] = useState(""); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null); const [evidenceDocumentId, setEvidenceDocumentId] = useState<string | null>(null);
  const uploadEvidence = async () => {
    if (!evidenceFile) return; setBusy(true);
    try {
      const types = await apiClient<{ items: { id: string; code: string }[] }>("/api/documents/types");
      const type = types.items.find((item) => item.code === "regularization_evidence");
      if (!type) throw new Error("Attendance evidence uploads are not configured.");
      const started = await apiClient<{ item: { id: string }; upload: { method: "PUT"; url: string; headers: Record<string, string>; expiresAt: string } }>("/api/documents/upload-url", {
        method: "POST", body: { employeeId, typeId: type.id, filename: evidenceFile.name, contentType: evidenceFile.type,
          sizeBytes: evidenceFile.size, expiresOn: null },
      });
      await uploadToStorage(started.upload, evidenceFile, () => {});
      await apiClient(`/api/documents/${started.item.id}/confirm`, { method: "POST" });
      setEvidenceDocumentId(started.item.id); setError("Evidence uploaded. Wait for the scan to finish before submitting the request.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Evidence could not be uploaded."); }
    finally { setBusy(false); }
  };
  const load = useCallback(async () => { const range = monthRange(month); setLoading(true);
    try { const query = new URLSearchParams({ from: range.start, to: range.end });
      const [data, requests, reports] = await Promise.all([
        apiClient<{ items: Day[]; provisional?: ProvisionalDay[]; calendar?: CalendarContext }>(`/api/attendance/me/days?${query}`),
        canRegularize ? apiClient<{ items: Regularization[] }>(`/api/attendance/me/regularizations?${query}`) : Promise.resolve({ items: [] as Regularization[] }),
        apiClient<{ items: ErrorReport[] }>(`/api/attendance/me/error-reports?${query}`),
      ]);
      // First view: move to the company's current month (its timezone), then load that month.
      const companyMonth = data.calendar?.today.slice(0, 7);
      if (!userPickedMonth.current && companyMonth && companyMonth !== month) { setMonth(companyMonth); return; }
      // Processed days and saved-but-unprocessed punches come from one response, so they never disagree or duplicate a date.
      setDays(data.items); setProvisional(new Map((data.provisional ?? []).map((day) => [day.date, day])));
      setCalendar(data.calendar ?? null); setRegularizations(requests.items); setErrorReports(reports.items); setError(null); }
    // A failed refresh keeps what was last confirmed on screen and offers a retry.
    catch (cause) { setError(cause instanceof Error ? cause.message : "Attendance could not be loaded."); }
    finally { setLoading(false); } }, [month, canRegularize]);
  useEffect(() => { queueMicrotask(() => void load()); }, [load]);
  // A punch saved from My Attendance (this or another tab) or a returning tab refreshes the history at once.
  useEffect(() => {
    const queueKey = pendingPunchesKey(tenantId, employeeId);
    const viewKey = `attendance-view:${tenantId}:${employeeId}`;
    queueMicrotask(() => setPendingPunches(readPendingPunches(localStorage.getItem(queueKey))));
    const onStorage = (event: StorageEvent) => {
      if (event.key === queueKey) setPendingPunches(readPendingPunches(event.newValue));
      if (event.key === queueKey || event.key === viewKey) void load();
    };
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    window.addEventListener("storage", onStorage); document.addEventListener("visibilitychange", onVisible);
    return () => { window.removeEventListener("storage", onStorage); document.removeEventListener("visibilitychange", onVisible); };
  }, [tenantId, employeeId, load]);
  const chooseMonth = (value: string) => { userPickedMonth.current = true; setMonth(value); };
  const open = async (day: Day) => { setSelected(day); setPunches(null); setBranchZone(null); setLocked(false); setShowErrorForm(false); setShowRegularize(false);
    try { const data = await apiClient<{ punches: Punch[]; zone: string; locked: boolean }>(`/api/attendance/days/${day.id}`);
      setPunches(data.punches); setBranchZone(data.zone); setLocked(data.locked); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Punch details could not be loaded."); } };
  const submit = async () => { if (!selected) return; setBusy(true);
    try { await apiClient("/api/attendance/me/regularizations", { method: "POST", body: { date: selected.date, kind, reason,
      ...(requestedInAt ? { requestedInLocal: requestedInAt } : {}), ...(requestedOutAt ? { requestedOutLocal: requestedOutAt } : {}),
      ...(evidenceDocumentId ? { evidenceDocumentId } : {}) } });
      setSelected(null); setReason(""); setShowRegularize(false); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The request could not be submitted."); }
    finally { setBusy(false); } };
  const reportError = async () => { if (!selected || !errorReason.trim()) return; setBusy(true);
    try { await apiClient("/api/attendance/me/error-reports", { method: "POST", body: { dayId: selected.id, reason: errorReason } });
      setShowErrorForm(false); setErrorReason(""); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The error report could not be sent."); }
    finally { setBusy(false); } };

  // Summary counts processed days only; a provisional today is never part of payable attendance.
  const count = (predicate: (day: Day) => boolean) => days?.filter(predicate).length ?? 0;
  const summary = { present: count((day) => ["present", "late", "corrected"].includes(day.status)), late: count((day) => day.status === "late"),
    halfDay: count((day) => day.status === "half_day"), absent: count((day) => day.status === "absent"),
    onLeave: count((day) => day.status === "on_leave"), holidays: count((day) => day.status === "holiday"),
    weeklyOffs: count((day) => day.status === "weekly_off"), payableDays: days?.reduce((total, day) => total + day.payableFraction, 0) ?? 0,
    attention: count((day) => day.status === "missing_punch" || day.flags.length > 0) };
  const summaryCards = [
    { key: "present", label: "Present", value: summary.present, icon: CircleCheck },
    { key: "late", label: "Late", value: summary.late, icon: Clock },
    { key: "halfDay", label: "Half day", value: summary.halfDay, icon: Timer },
    { key: "absent", label: "Absent", value: summary.absent, icon: UserX },
    { key: "onLeave", label: "On leave", value: summary.onLeave, icon: Umbrella },
    { key: "holidays", label: "Holidays", value: summary.holidays, icon: PartyPopper },
    { key: "weeklyOffs", label: "Weekly offs", value: summary.weeklyOffs, icon: Coffee },
    { key: "payableDays", label: "Payable days", value: Number.isInteger(summary.payableDays) ? summary.payableDays : summary.payableDays.toFixed(1), icon: CalendarCheck },
    { key: "attention", label: "Needs attention", value: summary.attention, icon: TriangleAlert },
  ];

  const range = monthRange(month);
  const calendarDates = Array.from({ length: Number(range.end.slice(8)) }, (_, index) => `${month}-${pad(index + 1)}`);
  const daysByDate = new Map(days?.map((day) => [day.date, day]) ?? []);
  const leadingBlanks = new Date(`${range.start}T00:00:00Z`).getUTCDay();
  const pendingByDate = new Map<string, number>();
  if (calendar) for (const punch of pendingPunches) { const date = dateInZone(punch.capturedAt, calendar.timezone); pendingByDate.set(date, (pendingByDate.get(date) ?? 0) + 1); }
  const context: Context = { calendar, provisional, pendingByDate };
  const states = new Map(calendarDates.map((date) => [date, dateState(date, daysByDate.get(date), context)]));
  const pendingDates = calendarDates.filter((date) => states.get(date)?.kind === "pending").length;
  const savedAwaiting = calendarDates.filter((date) => states.get(date)?.saved?.state === "pending_processing").length;
  const blocked = calendarDates.map((date) => states.get(date)?.saved).filter((saved) => saved?.state === "processing_blocked");
  const zone = branchZone ?? calendar?.timezone ?? undefined;
  const todayMonth = (calendar?.today ?? browserToday).slice(0, 7);
  const baseYear = Number(todayMonth.slice(0, 4));
  const selectedYear = Number(month.slice(0, 4));
  const years = [...new Set([...Array.from({ length: 7 }, (_, index) => baseYear - 5 + index), selectedYear])].sort((a, b) => a - b);

  // Status line: one banner at most, and never an empty state while attendance exists.
  let notice: { tone: "info" | "warning"; text: string } | null = null;
  if (days && !calendar) notice = { tone: "warning", text: "Attendance calendar is not configured for your account yet." };
  else if (days && blocked.length > 0) notice = { tone: "warning", text: `Your punches are saved, but ${blocked.length} ${blocked.length === 1 ? "date" : "dates"} cannot be processed until HR completes the attendance configuration${blocked[0]?.reason ? ` (${blocked[0].reason})` : ""}.` };
  else if (days && savedAwaiting > 0) notice = { tone: "info", text: `Your punches are saved. ${savedAwaiting} ${savedAwaiting === 1 ? "date is" : "dates are"} awaiting processing; final status is shown once processed.` };
  else if (days && pendingDates > 0) notice = { tone: "info", text: `Attendance for this period is awaiting processing (${pendingDates} past ${pendingDates === 1 ? "date" : "dates"} not processed yet).` };
  else if (days && days.length === 0) notice = { tone: "info", text: "No attendance records for this period." };

  return <div className="space-y-4">
    <div className="flex flex-wrap items-end justify-between gap-2">
      <div><h1 className="text-xl font-semibold tracking-tight">Attendance History</h1><p className="text-sm text-muted-foreground">View your daily attendance and working hours.</p></div>
      {calendar && <p className="text-xs text-muted-foreground">Times in {calendar.timezone}</p>}
    </div>

    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="icon" aria-label="Previous month" className="transition-colors" onClick={() => chooseMonth(shiftMonth(month, -1))}><ChevronLeft aria-hidden /></Button>
      <label className="sr-only" htmlFor="attendance-month">Month</label>
      <select id="attendance-month" value={Number(month.slice(5, 7))} onChange={(event) => chooseMonth(`${month.slice(0, 4)}-${pad(Number(event.target.value))}`)}
        className="h-8 rounded-md border bg-background px-2 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring">
        {MONTH_NAMES.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}
      </select>
      <label className="sr-only" htmlFor="attendance-year">Year</label>
      <select id="attendance-year" value={selectedYear} onChange={(event) => chooseMonth(`${event.target.value}-${month.slice(5, 7)}`)}
        className="h-8 rounded-md border bg-background px-2 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring">
        {years.map((year) => <option key={year} value={year}>{year}</option>)}
      </select>
      <Button variant="outline" size="icon" aria-label="Next month" className="transition-colors" onClick={() => chooseMonth(shiftMonth(month, 1))}><ChevronRight aria-hidden /></Button>
      <Button variant="outline" className="transition-colors" disabled={month === todayMonth} onClick={() => chooseMonth(todayMonth)}>Today</Button>
    </div>

    {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-danger-soft px-3 py-2 text-sm text-destructive">
      <span>{error}</span><Button variant="outline" size="sm" onClick={() => void load()}>Retry</Button></div>}
    {notice && !error && <div role="status" className={cn("flex items-start gap-2 rounded-lg border px-3 py-2 text-sm",
      notice.tone === "warning" ? "border-warning/30 bg-warning-soft text-warning" : "bg-muted/40 text-muted-foreground")}>
      {notice.tone === "warning" ? <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> : <Info className="mt-0.5 size-4 shrink-0" aria-hidden />}
      <span>{notice.text}</span></div>}
    {days === null && !error && <p role="status" className="text-sm text-muted-foreground">Loading attendance…</p>}
    {days !== null && loading && <p role="status" className="text-xs text-muted-foreground">Refreshing…</p>}

    <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 xl:grid-cols-9" aria-label="Attendance summary">
      {summaryCards.map((card) => { const Icon = card.icon; const tone = SUMMARY_TONE[card.key] ?? "grey"; return (
        <div key={card.key} className="flex min-w-0 items-center gap-2 rounded-lg border bg-card px-2.5 py-2 transition-colors hover:bg-muted/40">
          <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-md", TONE_CLASS[tone])}><Icon className="size-3.5" aria-hidden /></span>
          <span className="min-w-0"><span className="block text-base font-semibold leading-tight tabular-nums">{days ? card.value : "—"}</span>
            <span className="block truncate text-[11px] text-muted-foreground">{card.label}</span></span>
        </div>); })}
    </div>

    <div className="hidden overflow-hidden rounded-lg border md:block" aria-label="Monthly attendance calendar">
      <div className="grid grid-cols-7 border-b bg-muted/40 text-center text-xs font-medium text-muted-foreground">
        {WEEKDAYS.map((weekday) => <span key={weekday} className="py-2">{weekday}</span>)}
      </div>
      <div className="grid grid-cols-7 gap-px bg-border">
        {Array.from({ length: leadingBlanks }, (_, index) => <div key={`blank-${index}`} className="min-h-24 bg-muted/20" />)}
        {calendarDates.map((date) => <CalendarCell key={date} date={date} day={daysByDate.get(date)} state={states.get(date)!}
          zone={zone} today={date === calendar?.today} onOpen={(day) => void open(day)} />)}
      </div>
    </div>
    <div className="grid gap-1.5 md:hidden">
      {[...calendarDates].reverse().map((date) => <DayRow key={date} date={date} day={daysByDate.get(date)} state={states.get(date)!}
        zone={zone} today={date === calendar?.today} onOpen={(day) => void open(day)} />)}
    </div>

    <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground" aria-label="Attendance legend">
      {[["Present", "success"], ["Late", "late"], ["Half day", "half"], ["Absent", "danger"], ["Missing punch", "danger"], ["On leave", "leave"],
        ["Holiday", "holiday"], ["Weekly off", "grey"], ["Pending processing", "neutral"], ["Processing blocked", "late"], ["Auto clocked out", "late"], ["Upcoming", "upcoming"], ["Provisional / In progress", "provisional"]]
        .map(([text, tone]) => <li key={text} className="flex items-center gap-1.5"><span className={cn("size-2 rounded-full", DOT_CLASS[tone as Tone])} aria-hidden />{text}</li>)}
    </ul>

    <Dialog open={selected !== null} onOpenChange={(next) => { if (!next) setSelected(null); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        {selected && <>
          <DialogHeader>
            <DialogTitle>{dateLabel(selected.date)}</DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-1.5">
              <StatePill presentation={outcomeFor(selected.status)} />
              {selected.corrected && <span className={cn(PILL, TONE_CLASS.grey)}><Pencil className="size-2.5" aria-hidden />Corrected</span>}
              {locked && <span className={cn(PILL, TONE_CLASS.grey)}><Lock className="size-2.5" aria-hidden />Locked</span>}
            </DialogDescription>
          </DialogHeader>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-sm sm:grid-cols-3">
            {([["Clock in", clockLabel(selected.firstInAt, zone)], ["Clock out", clockLabel(selected.lastOutAt, zone)],
              ["Net hours", durationLabel(selected.netMinutes)], ["Break", durationLabel(selected.breakMinutes)],
              ["Late by", minutesLabel(selected.lateMinutes)], ["Early exit", minutesLabel(selected.earlyExitMinutes)],
              ["Shift", "Not available"], ["Shift timing", "Not available"], ["Policy", selected.policyVersionId ? "Applied" : "Not recorded"]] as const)
              .map(([term, value]) => <div key={term} className="min-w-0"><dt className="text-xs text-muted-foreground">{term}</dt><dd className="font-medium tabular-nums">{value}</dd></div>)}
          </dl>

          <section className="space-y-1.5 border-t pt-3">
            <h3 className="text-sm font-medium">How this was calculated</h3>
            <p className="text-sm">{selected.explanation?.primary ?? "No explanation recorded."}</p>
            {selected.explanation?.detail?.length ? <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">{selected.explanation.detail.map((text, index) => <li key={index}>{text}</li>)}</ul> : null}
            {selected.flags.length > 0 && <FlagList flags={selected.flags} limit={selected.flags.length} />}
          </section>

          <section className="space-y-1.5 border-t pt-3">
            <h3 className="text-sm font-medium">Raw punches</h3>
            {punches === null ? <p className="text-sm text-muted-foreground">Loading punches…</p> : punches.length ? <ul className="divide-y rounded-md border text-sm">
              {punches.map((punch) => <li key={punch.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-2.5 py-1.5">
                <span className="font-medium">{punchLabel(punch)}</span>
                <span className="tabular-nums text-muted-foreground">{new Intl.DateTimeFormat("en-GB", { timeZone: zone, dateStyle: "medium", timeStyle: "short" }).format(new Date(punch.at))}</span>
                {punch.flags.length > 0 && <span className="w-full text-xs text-amber-700 dark:text-amber-400">{punch.flags.map(label).join(", ")}</span>}
                {punch.closure && <span className="w-full text-xs text-muted-foreground">System-generated, not confirmed working time. Scheduled closure {new Intl.DateTimeFormat("en-GB", { timeZone: zone, dateStyle: "medium", timeStyle: "short" }).format(new Date(punch.closure.scheduledAt))}; ran {new Intl.DateTimeFormat("en-GB", { timeZone: zone, dateStyle: "medium", timeStyle: "short" }).format(new Date(punch.closure.executedAt))}.</span>}
                {punch.location && <span className="w-full text-xs text-muted-foreground tabular-nums">{punch.location.latitude}, {punch.location.longitude}</span>}
              </li>)}</ul> : <p className="text-sm text-muted-foreground">No punches recorded.</p>}
          </section>

          <section className="space-y-1.5 border-t pt-3 text-sm">
            <h3 className="font-medium">Requests and corrections</h3>
            {selected.corrected && <p className="text-muted-foreground">Corrected by HR{selected.correctionReason ? `: ${selected.correctionReason}` : ""}</p>}
            {regularizations.filter((request) => request.date === selected.date).map((request) => <p key={request.id} className="flex flex-wrap items-center gap-2">
              <span>{label(request.kind)} request</span><span className={cn(PILL, TONE_CLASS.neutral)}>{label(request.status)}</span>
              {request.approvalRequestId && <Link href={`/requests?requestId=${encodeURIComponent(request.approvalRequestId)}`} className="text-primary underline-offset-4 hover:underline">View request status</Link>}</p>)}
            {errorReports.filter((report) => report.date === selected.date).map((report) => <p key={report.id} className="flex flex-wrap items-center gap-2">
              <span>Error report: {report.reason}</span><span className={cn(PILL, TONE_CLASS.neutral)}>{label(report.status)}</span>
              {report.resolutionReason && <span className="text-xs text-muted-foreground">Resolved: {report.resolutionReason}</span>}</p>)}
            {!selected.corrected && !regularizations.some((request) => request.date === selected.date) && !errorReports.some((report) => report.date === selected.date) && <p className="text-muted-foreground">Nothing requested for this day.</p>}
          </section>

          {canRegularize && showRegularize && <section className="space-y-2.5 rounded-lg border bg-muted/30 p-3">
            <h3 className="text-sm font-medium">Request regularization</h3>
            <label className="block text-xs text-muted-foreground">Request type
              <select className="mt-1 h-8 w-full rounded-md border bg-background px-2 text-sm text-foreground" value={kind} onChange={(event) => setKind(event.target.value)}>
                <option value="missing_in">Missing clock in</option><option value="missing_out">Missing clock out</option><option value="wrong_time">Wrong time</option><option value="on_duty">On duty</option>
              </select></label>
            <label className="block text-xs text-muted-foreground">Requested clock in ({zone ?? "branch time"})<Input className="mt-1" type="datetime-local" value={requestedInAt} onChange={(event) => setRequestedInAt(event.target.value)} /></label>
            <label className="block text-xs text-muted-foreground">Requested clock out ({zone ?? "branch time"})<Input className="mt-1" type="datetime-local" value={requestedOutAt} onChange={(event) => setRequestedOutAt(event.target.value)} /></label>
            <label className="block text-xs text-muted-foreground">Reason<Textarea className="mt-1" value={reason} onChange={(event) => setReason(event.target.value)} rows={3} /></label>
            <label className="block text-xs text-muted-foreground">Evidence (if required)<Input className="mt-1" type="file" onChange={(event) => setEvidenceFile(event.target.files?.[0] ?? null)} /></label>
            {evidenceFile && <Button variant="outline" size="sm" disabled={busy} onClick={() => void uploadEvidence()}>Upload evidence</Button>}
            {evidenceDocumentId && <p className="text-xs text-muted-foreground">Evidence attached; the scan must finish before submission.</p>}
            <div className="flex justify-end"><Button size="sm" disabled={busy || !reason.trim()} onClick={() => void submit()}>Submit request</Button></div>
          </section>}

          {showErrorForm && <section className="space-y-2.5 rounded-lg border bg-muted/30 p-3">
            <label className="block text-xs text-muted-foreground">Describe the attendance error<Textarea className="mt-1" value={errorReason} onChange={(event) => setErrorReason(event.target.value)} rows={3} /></label>
            <div className="flex justify-end"><Button size="sm" disabled={busy || !errorReason.trim()} onClick={() => void reportError()}>Send to HR</Button></div>
          </section>}

          <DialogFooter className="flex-wrap items-center justify-between gap-2 sm:justify-between">
            <div className="flex flex-wrap gap-1">
              {canRegularize && <Button variant="outline" size="sm" aria-expanded={showRegularize} onClick={() => setShowRegularize((value) => !value)}>Regularize</Button>}
              <Button variant="ghost" size="sm" aria-expanded={showErrorForm} onClick={() => setShowErrorForm((value) => !value)}>Report an error</Button>
            </div>
            <Button variant="outline" size="sm" onClick={() => setSelected(null)}>Close</Button>
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  </div>;
}

// Spec 51: what the My Attendance card and the dashboard card show as the current state. The API decides the state
// (`live`, built from the Spec 50 evaluation of the day); this only adds what the browser alone knows — punches still
// waiting in the offline queue — and picks a colour. It calculates no attendance.

export type PunchKind = "in" | "out" | "break_start" | "break_end";

export type LiveAttendance = {
  activity: "not_clocked_in" | "clocked_in" | "on_break" | "clocked_out";
  activityLabel: string;
  state: "on_time" | "late" | "missing_clock_out" | "not_clocked_in" | "no_shift" | "day_result" | "auto_clock_out";
  stateLabel: string;
  explanation: string;
  attention: boolean;
  review: { required: boolean; reasons: string[] };
};

export type Tone = "success" | "warning" | "danger" | "neutral";

export type AttendanceDisplay = {
  activityLabel: string;
  /** Null when it would repeat the activity ("Not Clocked In"). */
  stateLabel: string | null;
  tone: Tone;
  explanation: string;
  attention: boolean;
  reviewReasons: string[];
  pendingSync: boolean;
};

const ACTIVITY_AFTER: Record<PunchKind, string> = { in: "Clocked In", break_end: "Clocked In", break_start: "On Break", out: "Clocked Out" };

const DAY_TONE: Record<string, Tone> = { Present: "success", Late: "warning", "Half Day": "warning", Absent: "danger", "Missing Punch": "danger" };

const toneOf = (live: LiveAttendance): Tone => {
  if (live.state === "on_time") return "success";
  if (live.state === "late") return "warning";
  if (live.state === "missing_clock_out") return "danger";
  if (live.state === "auto_clock_out") return "warning";
  if (live.state === "day_result") return DAY_TONE[live.stateLabel] ?? "neutral";
  return "neutral";
};

export function attendanceDisplay(
  view: { live?: LiveAttendance; result: { explanation: { primary: string } } },
  pending: readonly { kind: PunchKind }[],
): AttendanceDisplay {
  const last = pending.at(-1);
  if (last) {
    // Not recorded yet: the server has not seen these punches, so no attendance status is claimed.
    return {
      activityLabel: ACTIVITY_AFTER[last.kind], stateLabel: "Pending Sync", tone: "warning",
      explanation: "Saved on this device. It is sent automatically when you are back online.",
      attention: false, reviewReasons: [], pendingSync: true,
    };
  }
  const live = view.live;
  // A replay of a punch stored before `live` existed: show the day's own explanation until the next refresh.
  if (!live) return { activityLabel: "Today", stateLabel: null, tone: "neutral", explanation: view.result.explanation.primary, attention: false, reviewReasons: [], pendingSync: false };
  return {
    activityLabel: live.activityLabel,
    stateLabel: live.stateLabel === live.activityLabel ? null : live.stateLabel,
    tone: toneOf(live),
    explanation: live.explanation,
    attention: live.attention,
    reviewReasons: live.review.reasons,
    pendingSync: false,
  };
}

// Employee attendance history (/ess/attendance): a date with no processed day.
export type CalendarContext = { today: string; timezone: string; joinedOn: string | null };
export type Provisional = { date: string; live?: { activityLabel: string; stateLabel: string } };

/**
 * A date with saved punches but no processed attendance day (`GET /api/attendance/me/days` → `provisional`). Built by the
 * server from the stored punches and the same evaluator My Attendance uses; it carries no attendance status, because the day
 * is not finalized, and it is never payable attendance.
 */
export type ProvisionalState = "in_progress" | "pending_processing" | "processing_blocked" | "auto_clocked_out";
export type ProvisionalDay = {
  date: string; state: ProvisionalState; stateLabel: string; reason: string | null;
  firstInAt: string | null; lastOutAt: string | null;
  workedMinutes: number | null; netMinutes: number | null; breakMinutes: number | null;
  shift: { name: string; startAt: string | null; endAt: string | null } | null;
  punches: { id: string; kind: string; punchedAt: string; reviewFlags: string[]; automatic?: boolean }[];
  /** The system closed the session: the actual departure time is pending review. */
  reviewRequired?: boolean;
  provisional: true;
};
export type PendingPunch = { kind: PunchKind; capturedAt: string };

/** The device's offline queue (written by the My Attendance card); never server-confirmed attendance. */
export const pendingPunchesKey = (tenantId: string, employeeId: string): string => `attendance-pending:${tenantId}:${employeeId}`;
export const readPendingPunches = (raw: string | null): PendingPunch[] => {
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is PendingPunch => typeof item === "object" && item !== null && typeof item.capturedAt === "string") : [];
  } catch { return []; }
};

/**
 * What the history shows for a date without a processed day but with saved or queued punches. Server-saved punches win: their
 * processing state is shown, and queued punches are only an addition ("1 pending sync"). Queued punches alone are "Pending
 * Sync" — the server has not confirmed them, so they are never shown as recorded attendance.
 */
export function provisionalDayLabel(day: ProvisionalDay | undefined, pendingSync: number): { label: string; state: ProvisionalState | "pending_sync"; detail: string | null } | null {
  const queued = pendingSync > 0 ? `${pendingSync} pending sync` : null;
  if (day) return { label: day.stateLabel, state: day.state,
    detail: day.state === "processing_blocked" ? day.reason ?? queued : day.state === "auto_clocked_out" ? "Pending review" : queued };
  if (pendingSync > 0) return { label: "Pending Sync", state: "pending_sync", detail: "Saved on this device, not yet confirmed" };
  return null;
}
/** The label of a date with no processed day: never a claimed status, only why there is none yet. */
export const unprocessedLabel = (onDate: string, calendar: CalendarContext | null, provisional: Provisional | null): string => {
  if (!calendar) return "Not processed";
  if (calendar.joinedOn && onDate < calendar.joinedOn) return "Before joining";
  if (onDate > calendar.today) return "Upcoming";
  if (onDate === calendar.today || provisional?.date === onDate) {
    const live = provisional?.date === onDate ? provisional.live : undefined;
    return live ? `Today · ${live.stateLabel || live.activityLabel} (provisional)` : "Today · provisional";
  }
  return "Not processed yet";
};

/** Where an employee stands on the current attendance workday (from the API's `lifecycle`). */
export type Lifecycle = "not_clocked_in" | "clocked_in" | "completed" | "auto_clocked_out";
export type PunchTiming = { clockInOpensAt: string | null; autoClockOutAt: string | null };

/**
 * A time for the card: just the clock time when it falls on the same local date as `reference`, otherwise with the day, so a
 * night shift's next-day clock-out reads "Thu 11 Dec, 9:00 AM". Display only.
 */
export function momentLabel(iso: string, zone: string, reference: Date): string {
  const day = (value: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(value);
  const at = new Date(iso);
  const clock = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(at);
  if (day(at) === day(reference)) return clock;
  return `${new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short" }).format(at)}, ${clock}`;
}

/** Whether Clock In is still closed at `now` (before the configured Early Clock In window opens). */
export const clockInNotYetOpen = (timing: PunchTiming | undefined, now: Date | null): boolean =>
  Boolean(timing?.clockInOpensAt && now && now.getTime() < Date.parse(timing.clockInOpensAt));

/**
 * What the offline queue does with a punch the server refused (409), by the refusal's `details.reason`. An idempotent replay
 * is never a 409 (the server returns the first response), so it is not handled here.
 *  - `duplicate`: the same action is already recorded (a second Clock In while clocked in, a second break start).
 *  - `completed`: the workday already has the employee's own Clock In and Clock Out.
 *  These two carry nothing the record lacks; they leave the device with a visible note.
 *  - `keep`: everything else — closed automatically before the punch arrived, a passed deadline, outside the window, no
 *    Clock In, an unknown reason. The punch may be the only evidence of a real time, so it stays on the device, listed with
 *    its captured time, until the employee dismisses it after requesting a correction.
 */
export type OfflineConflictOutcome = "duplicate" | "completed" | "keep";
export const offlineConflictOutcome = (kind: PunchKind, reason: unknown): OfflineConflictOutcome => {
  if (reason === "attendance_completed" && (kind === "in" || kind === "out")) return "completed";
  if (kind === "in" && reason === "already_clocked_in") return "duplicate";
  if (kind === "break_start" && reason === "already_on_break") return "duplicate";
  return "keep";
};

/** A punch saved offline that the server did not record, kept on this device as evidence for a correction request. */
export type UnrecordedPunch = { kind: PunchKind; capturedAt: string; idempotencyKey: string; message: string; reason: string | null };
export const unrecordedPunchesKey = (tenantId: string, employeeId: string): string => `attendance-unrecorded:${tenantId}:${employeeId}`;
export const readUnrecordedPunches = (raw: string | null): UnrecordedPunch[] => {
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is UnrecordedPunch => typeof item === "object" && item !== null
      && ["in", "out", "break_start", "break_end"].includes((item as UnrecordedPunch).kind)
      && typeof (item as UnrecordedPunch).capturedAt === "string" && typeof (item as UnrecordedPunch).idempotencyKey === "string"
      && typeof (item as UnrecordedPunch).message === "string");
  } catch {
    return [];
  }
};

// Spec 51: what the My Attendance card and the dashboard card show as the current state. The API decides the state
// (`live`, built from the Spec 50 evaluation of the day); this only adds what the browser alone knows — punches still
// waiting in the offline queue — and picks a colour. It calculates no attendance.

export type PunchKind = "in" | "out" | "break_start" | "break_end";

export type LiveAttendance = {
  activity: "not_clocked_in" | "clocked_in" | "on_break" | "clocked_out";
  activityLabel: string;
  state: "on_time" | "late" | "missing_clock_out" | "not_clocked_in" | "no_shift" | "day_result";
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

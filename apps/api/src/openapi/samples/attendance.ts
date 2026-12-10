// Employee web attendance (spec 51). Vikram Desai (EMP-0017) of Acme Technologies punches in from Bengaluru (Asia/Kolkata,
// UTC+05:30) on the synthetic day in world.ts, 12 minutes after a 09:30 shift start with a 10-minute grace: a late arrival
// that the provisional result explains in words. Every value is fictional.
import type { ResponseSample } from "../response-samples.js";
import { apiError } from "./errors.js";
import { cuid, TODAY } from "./world.js";
import { ATTENDANCE_RECORD_SAMPLES } from "./attendance-records.js";

// `result` is the Spec 50 evaluation so far: an in-only day reads as a missing check-out until the employee clocks out.
// `live` is what the employee sees while the shift is in progress.
const provisionalResult = {
  status: "missing_punch",
  flags: ["late", "missing_check_out"],
  firstInAt: `${TODAY}T04:12:00.000Z`,
  lastOutAt: null,
  workedMinutes: 0,
  breakMinutes: 0,
  netMinutes: 0,
  lateMinutes: 12,
  earlyExitMinutes: 0,
  leaveFraction: 0,
  lopFraction: 1,
  payableFraction: 0,
  explanation: {
    primary: "Missing punch — check-out is missing.",
    detail: ["Rule: Standard Attendance Policy v3 · Company.", "Arrival: 9:42 AM; 12 min after the applicable shift start."],
  },
};

const live = {
  activity: "clocked_in",
  activityLabel: "Clocked In",
  state: "late",
  stateLabel: "Late by 12 min",
  explanation: "Shift starts at 09:30 AM with a 10-minute grace period.",
  attention: false,
  review: { required: false, reasons: [] as string[] },
  provisional: true as const,
};

const clockIn = {
  id: cuid("punch:vikram:in"),
  kind: "in",
  punchedAt: `${TODAY}T04:12:00.000Z`,
  reviewFlags: [] as string[],
};

const today = {
  date: TODAY,
  zone: "Asia/Kolkata",
  provisional: true as const,
  webPunchEnabled: true,
  breakMode: "fixed",
  nextAction: "out" as const,
  lifecycle: "clocked_in" as const,
  timing: { earlyClockInMinutes: 120, autoClockOutMinutes: 240, clockInOpensAt: `${TODAY}T02:00:00.000Z`, autoClockOutAt: `${TODAY}T17:00:00.000Z`, acceptsPunchesUntil: `${TODAY}T17:00:00.000Z` },
  autoClockOut: null,
  shift: { name: "Morning Shift", startAt: `${TODAY}T04:00:00.000Z`, endAt: `${TODAY}T13:00:00.000Z` },
  policy: { name: "Standard Attendance Policy", version: 3 },
  result: provisionalResult,
  punches: [clockIn],
  live,
};

const ATTENDANCE_BASE_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "attendance.me": {
    "200": { example: today },
    "403": { example: apiError("FORBIDDEN", "Web attendance is disabled by your attendance policy") },
  },
  "attendance.eligibility": {
    "200": { example: { available: true, reason: null, webPunchEnabled: true } },
    "403": { example: apiError("FORBIDDEN", "A linked employee record is required") },
  },
  "attendance.punch": {
    "201": { example: today },
    "400": { example: apiError("VALIDATION_ERROR", "This attendance punch is older than the allowed 48 hours. Please request attendance regularization.") },
    "403": { example: apiError("FORBIDDEN", "Web attendance is disabled by your attendance policy") },
    "409": { example: apiError("CONFLICT", "You are already clocked in.") },
    "429": { example: apiError("TOO_MANY_REQUESTS", "Too many attendance requests. Please try again shortly.") },
  },
};

export const ATTENDANCE_SAMPLES: Record<string, Record<string, ResponseSample>> = { ...ATTENDANCE_BASE_SAMPLES, ...ATTENDANCE_RECORD_SAMPLES };

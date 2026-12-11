// Attendance register, regularization, error reports and lock responses (specs 52-56). Every value is fictional and
// shares the synthetic day in world.ts, so the Swagger examples read as one employee's month.
import type { ResponseSample } from "../response-samples.js";
import { cuid, TODAY } from "./world.js";

const DAY_ID = cuid("attendance-day:vikram:today");
const REGULARIZATION_ID = cuid("regularization:vikram:missing-out");
const LOCK_ID = cuid("period-lock:company:november");
const PAGE = { total: 1, page: 1 } as const;

const dayRow = {
  id: DAY_ID,
  date: TODAY,
  status: "late",
  firstInAt: `${TODAY}T04:12:00.000Z`,
  lastOutAt: null,
  netMinutes: 0,
  lateMinutes: 12,
  earlyExitMinutes: 0,
  payableFraction: 0,
  lopFraction: 1,
  flags: ["late", "missing_check_out"],
  isCorrected: false,
  explanation: { primary: "Late by 12 minutes against a 09:30 start with a 10-minute grace.", detail: [] },
};

const punch = {
  id: cuid("punch:vikram:in"),
  kind: "in",
  punchedAt: `${TODAY}T04:12:00.000Z`,
  source: "web",
  reviewFlags: [],
  reviewed: false,
  location: null,
};

const regularizationRow = {
  id: REGULARIZATION_ID,
  date: "2026-11-03",
  kind: "missing_out",
  status: "pending",
  reason: "I left at 18:30 but missed clocking out.",
  requestedOutAt: "2026-11-03T13:00:00.000Z",
  approvalRequestId: cuid("approval:regularization:1"),
  evidence: null,
};

const adjustmentRow = {
  id: cuid("adjustment:vikram:november"),
  attendanceDayId: DAY_ID,
  beforeStatus: "absent",
  afterStatus: "present",
  payableDelta: 1,
  lopDelta: -1,
  status: "queued",
  reason: "HR verified the missed punch after finalization.",
};

const lockRow = { id: LOCK_ID, legalEntityId: cuid("legal-entity:acme"), periodStart: "2026-11-01", periodEnd: "2026-11-30", finalizedDays: 412 };

export const ATTENDANCE_RECORD_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "attendance.daysList": { "200": { example: { items: [{ ...dayRow, employee: { id: cuid("employee:vikram"), code: "EMP-0017", name: "Vikram Desai" } }], ...PAGE } } },
  "attendance.daysMine": { "200": { example: { items: [dayRow], ...PAGE, calendar: { today: TODAY, timezone: "Asia/Kolkata", joinedOn: null },
    provisional: [{ date: TODAY, state: "in_progress", stateLabel: "In progress", reason: null, firstInAt: null, lastOutAt: null, workedMinutes: null, netMinutes: null,
      breakMinutes: null, shift: null, punches: [], provisional: true }] } } },
  "attendance.dayDetail": { "200": { example: { dayId: DAY_ID, date: TODAY, status: "late", punches: [punch], review: null, explanation: dayRow.explanation } } },
  "attendance.dayCorrect": { "200": { example: { id: DAY_ID, corrected: true } } },
  "attendance.dayUnpin": { "200": { example: { id: DAY_ID, pinned: false } } },
  "attendance.exceptions": { "200": { example: { items: [{ id: DAY_ID, employeeId: cuid("employee:vikram"), employeeName: "Vikram Desai", employeeCode: "EMP-0017", date: TODAY,
    type: "late_arrival", owner: "Employee", state: "open", nextAction: "Regularize", href: `/attendance?view=daily&employeeId=${cuid("employee:vikram")}&from=${TODAY}&to=${TODAY}` }], ...PAGE } } },
  "attendance.live": { "200": { example: { provisional: true, date: TODAY, timezone: "Asia/Kolkata", generatedAt: `${TODAY}T05:10:00.000Z`,
    items: [{ employeeId: cuid("employee:vikram"), employeeName: "Vikram Desai", employeeCode: "EMP-0017", provisional: true, date: TODAY, zone: "Asia/Kolkata",
      configured: true, shift: { name: "General 09:30-18:30", startAt: `${TODAY}T04:00:00.000Z`, endAt: `${TODAY}T13:00:00.000Z` },
      policy: { name: "Attendance rules", version: 1 }, clockInAt: `${TODAY}T04:05:00.000Z`, clockOutAt: null, punchCount: 1,
      activity: "clocked_in", activityLabel: "Clocked In", stateLabel: "On Time", explanation: "Shift starts at 09:30 AM with a 10-minute grace period.",
      attention: false, lateMinutes: 0, workMinutes: 65, breakMinutes: 0, flags: [], reviewFlags: [], needsReview: false }],
    total: 1, page: 1, pageSize: 50, summary: { employees: 1, clockedIn: 1, onBreak: 0, clockedOut: 0, notClockedIn: 0 } } } },
  "attendance.filterOptions": {
    "200": { example: {
      employees: [{ id: cuid("employee:vikram"), name: "Vikram Desai", code: "EMP-0017" }],
      employeesTruncated: false,
      legalEntities: [{ id: cuid("legal-entity:acme"), name: "Acme Technologies" }],
      branches: [{ id: cuid("branch:bengaluru"), name: "Bengaluru" }],
      departments: [{ id: cuid("department:engineering"), name: "Engineering" }],
    } },
  },
  "attendance.reviewList": { "200": { example: { items: [{ id: cuid("punch:vikram:out"), punchedAt: `${TODAY}T12:40:00.000Z`, reviewFlags: ["out_of_fence"], distanceBand: "1–5 km" }], total: 1, unreviewed: 1 } } },
  "attendance.reviewDetail": { "200": { example: { id: cuid("punch:vikram:out"), history: [{ id: cuid("punch-review:1"), reviewerUserId: cuid("user:hr"), note: "Confirmed with employee", reviewedAt: `${TODAY}T13:00:00.000Z` }] } } },
  "attendance.reviewFilterOptions": { "200": { example: {
    employees: [{ id: cuid("employee:vikram"), name: "Vikram Desai", code: "EMP-0017" }],
    employeesTruncated: false,
    legalEntities: [{ id: cuid("legal-entity:acme"), name: "Acme Technologies" }],
    branches: [{ id: cuid("branch:bengaluru"), name: "Bengaluru" }],
    departments: [{ id: cuid("department:engineering"), name: "Engineering" }],
  } } },
  "attendance.reviewMark": { "200": { example: { reviewed: true, reviewId: cuid("punch-review:1") } } },
  "attendance.process": { "202": { example: { jobId: cuid("job:attendance-process:1"), queued: true } } },
  "attendance.regularizationMine": { "200": { example: { items: [regularizationRow], total: 1 } } },
  "attendance.regularizationSubmit": { "201": { example: { id: REGULARIZATION_ID, approvalRequestId: regularizationRow.approvalRequestId } } },
  "attendance.regularizationWithdraw": { "200": { example: { requestId: REGULARIZATION_ID } } },
  "attendance.regularizationDetail": { "200": { example: { ...regularizationRow, currentDay: { status: "absent", netMinutes: 0 }, period: { start: "2026-11-01", end: "2026-11-30", cap: 3, count: 1 } } } },
  "attendance.regularizationEvidence": { "200": { example: { url: "https://files.example.test/attendance-evidence/sample-request.pdf?expires=300" } } },
  "attendance.errorReportsMine": { "200": { example: { items: [{ id: cuid("error-report:1"), attendanceDayId: DAY_ID, reason: "The approved on-duty day is still marked absent.", status: "open" }], total: 1 } } },
  "attendance.errorReportsCreate": { "201": { example: { id: cuid("error-report:1"), attendanceDayId: DAY_ID, reason: "The approved on-duty day is still marked absent.", status: "open" } } },
  "attendance.lockEntities": { "200": { example: { items: [{ id: cuid("legal-entity:acme"), name: "Acme Technologies" }] } } },
  "attendance.lockCreate": { "201": { example: { id: LOCK_ID, period: { start: "2026-11-01", end: "2026-11-30" }, counts: { unprocessed: 0, pinned: 0 }, finalizedDays: lockRow.finalizedDays } } },
  "attendance.lockReopen": { "200": { example: { id: LOCK_ID, reopened: true, voidedAdjustments: 1 } } },
  "attendance.lockOverride": { "200": { example: { dayId: DAY_ID, adjustmentId: adjustmentRow.id } } },
  "attendance.lockedList": { "200": { example: { items: [{ ...dayRow, lockId: LOCK_ID, baseline: { status: "absent", payableFraction: 0 } }], ...PAGE } } },
  "attendance.lockedAdjustments": { "200": { example: { items: [adjustmentRow], ...PAGE } } },
};

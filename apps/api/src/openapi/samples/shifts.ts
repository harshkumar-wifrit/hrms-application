// Shift master and roster (spec 49). The shifts, rotations and rosters below are fictional examples for the synthetic company
// in world.ts, not anyone's working-time policy. Hours come from the shared `shiftHours`, the same rule the API applies.
// Bengaluru is on IST (UTC+5:30): 09:00 there is 03:30 UTC.
import { shiftHours, type ShiftKind } from "@hrms/shared";
import type { ResponseSample } from "../response-samples.js";
import { apiError } from "./errors.js";
import { BRANCHES, DEPARTMENTS, LEGAL_ENTITIES, PEOPLE, TENANT, TODAY, cuid } from "./world.js";

const HR = PEOPLE.priya.userId;
const CREATED_AT = "2026-11-20T05:30:00.000Z";

type Timing = {
  startTime: string; endTime: string; scheduledBreakMinutes: number; breakPaid: boolean; requiredMinutes: number | null;
  coreStart: string | null; coreEnd: string | null; graceInMinutes: number | null; halfDayMinutes: number | null;
};

const versionOf = (seed: string, kind: ShiftKind, effectiveFrom: string, effectiveTo: string | null, timing: Timing, changeReason: string | null) => ({
  id: cuid(`shift-version:${seed}`),
  effectiveFrom,
  effectiveTo,
  startTime: timing.startTime,
  endTime: timing.endTime,
  crossesMidnight: timing.endTime < timing.startTime,
  scheduledBreakMinutes: timing.scheduledBreakMinutes,
  breakPaid: timing.breakPaid,
  breakStart: null,
  breakEnd: null,
  requiredMinutes: timing.requiredMinutes,
  coreStart: timing.coreStart,
  coreEnd: timing.coreEnd,
  graceInMinutes: timing.graceInMinutes,
  graceOutMinutes: null,
  halfDayMinutes: timing.halfDayMinutes,
  fullDayMinutes: null,
  earlyClockInMinutes: null,
  autoClockOutMinutes: null,
  changeReason,
  createdBy: HR,
  createdAt: CREATED_AT,
  hours: shiftHours(timing, kind),
});

const GENERAL_ID = cuid("shift:general");
const NIGHT_ID = cuid("shift:night");
const FLEXI_ID = cuid("shift:flexi");

const generalTiming: Timing = { startTime: "09:00", endTime: "18:00", scheduledBreakMinutes: 60, breakPaid: false, requiredMinutes: null, coreStart: null, coreEnd: null, graceInMinutes: 15, halfDayMinutes: 240 };
const generalV1 = versionOf("general:1", "fixed", "2026-04-01", "2027-03-31", generalTiming, null);
const generalV2 = versionOf("general:2", "fixed", "2027-04-01", null, { ...generalTiming, startTime: "09:30", endTime: "18:30" }, "Office hours move 30 minutes later");
const nightV1 = versionOf("night:1", "fixed", "2026-04-01", null, { startTime: "22:00", endTime: "06:00", scheduledBreakMinutes: 30, breakPaid: true, requiredMinutes: null, coreStart: null, coreEnd: null, graceInMinutes: 10, halfDayMinutes: 240 }, null);
const flexiV1 = versionOf("flexi:1", "flexible", "2026-04-01", null, { startTime: "08:00", endTime: "20:00", scheduledBreakMinutes: 0, breakPaid: false, requiredMinutes: 480, coreStart: "11:00", coreEnd: "16:00", graceInMinutes: null, halfDayMinutes: null }, null);

const general = {
  id: GENERAL_ID, code: "GENERAL", name: "General Shift", kind: "fixed", status: "active",
  current: generalV1, upcoming: generalV2, versionCount: 2, usage: { assignments: 41, defaults: 1, rosterOverrides: 3 },
};
const night = {
  id: NIGHT_ID, code: "NIGHT", name: "Night Support", kind: "fixed", status: "active",
  current: nightV1, upcoming: null, versionCount: 1, usage: { assignments: 6, defaults: 0, rosterOverrides: 1 },
};
const flexi = {
  id: FLEXI_ID, code: "FLEXI", name: "Flexible Day", kind: "flexible", status: "active",
  current: flexiV1, upcoming: null, versionCount: 1, usage: { assignments: 9, defaults: 0, rosterOverrides: 0 },
};
const generalDetail = { shift: general, versions: [generalV2, generalV1] };
const newShift = {
  shift: { ...general, id: cuid("shift:evening"), code: "EVENING", name: "Evening Shift", current: null, upcoming: versionOf("evening:1", "fixed", "2027-01-01", null, { ...generalTiming, startTime: "14:00", endTime: "23:00" }, null), versionCount: 1, usage: { assignments: 0, defaults: 0, rosterOverrides: 0 } },
  versions: [versionOf("evening:1", "fixed", "2027-01-01", null, { ...generalTiming, startTime: "14:00", endTime: "23:00" }, null)],
};

const ROTATION_ID = cuid("rotation:5-2");
const rotationSteps = [
  { position: 1, shiftId: GENERAL_ID, shiftCode: "GENERAL", shiftName: "General Shift", days: 5 },
  { position: 2, shiftId: null, shiftCode: null, shiftName: null, days: 2 },
];
const rotationPublished = {
  id: ROTATION_ID, name: "Example 5-on 2-off", anchorDate: "2027-01-04", status: "published", cycleDays: 7, steps: rotationSteps,
  assignments: 12, publishedAt: "2026-11-21T06:00:00.000Z", createdBy: HR,
};
const rotationDraft = { ...rotationPublished, status: "draft", assignments: 0, publishedAt: null };

const companyDefault = {
  id: cuid("shift-default:company"), branchId: null, branchName: null, shiftId: GENERAL_ID, shiftCode: "GENERAL", shiftName: "General Shift",
  effectiveFrom: "2026-04-01", effectiveTo: null, current: true,
};
const puneDefault = {
  id: cuid("shift-default:pune"), branchId: BRANCHES.pune.id, branchName: BRANCHES.pune.name, shiftId: FLEXI_ID, shiftCode: "FLEXI", shiftName: "Flexible Day",
  effectiveFrom: "2027-01-01", effectiveTo: null, current: false,
};

const generalRef = { id: GENERAL_ID, code: "GENERAL", name: "General Shift" };
const nightRef = { id: NIGHT_ID, code: "NIGHT", name: "Night Support" };
const assignment = {
  id: cuid("assignment:aarav:general"), shift: generalRef, rotation: null, effectiveFrom: "2026-05-04", effectiveTo: null,
  reason: "Joined on the general shift", batchId: null, createdBy: HR, createdAt: "2026-05-04T04:00:00.000Z", cancellable: false,
};
const nextAssignment = {
  id: cuid("assignment:aarav:night"), shift: nightRef, rotation: null, effectiveFrom: "2027-01-04", effectiveTo: null,
  reason: "Moves to night support", batchId: null, createdBy: HR, createdAt: CREATED_AT, cancellable: true,
};
const endedAssignment = { ...assignment, effectiveTo: "2027-01-03" };

const override = {
  id: cuid("override:aarav:2026-12-04"), employeeId: PEOPLE.aarav.employeeId, date: "2026-12-04", shift: nightRef, off: false,
  reason: "Covering the night support desk", createdBy: HR, createdAt: CREATED_AT, updatedBy: null, updatedAt: CREATED_AT,
};

const previewRows = [
  { rowNumber: null, employeeId: PEOPLE.ishita.employeeId, employeeCode: PEOPLE.ishita.code, employeeName: PEOPLE.ishita.name, currentLabel: "Company default: GENERAL", proposedLabel: "FLEXI", closesAssignmentIds: [], status: "ready", messages: [] },
  { rowNumber: null, employeeId: PEOPLE.neha.employeeId, employeeCode: PEOPLE.neha.code, employeeName: PEOPLE.neha.name, currentLabel: "GENERAL from 11 May 2026", proposedLabel: "FLEXI", closesAssignmentIds: [cuid("assignment:neha:general")], status: "warning", messages: ["Ends the current assignment (GENERAL) on 3 Jan 2027"] },
];
const preview = {
  effectiveFrom: "2027-01-04", effectiveTo: null, total: 2, counts: { ready: 1, warning: 1, conflict: 0, error: 0 }, canConfirm: true,
  fingerprint: "3f9a1c0d5e7b2a4c6d8e0f1a2b3c4d5e", rows: previewRows,
};
const csvPreview = { ...preview, rows: previewRows.map((row, index) => ({ ...row, rowNumber: index + 2 })) };
const confirmed = { batchId: "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b", applied: 2 };

// The week of Monday 30 Nov 2026. Weekly offs are not configured yet (spec 50), so every day shows what the schedule answers.
const WEEK = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
const generalDay = (date: string) => ({
  date, status: "scheduled", missingReason: null, source: "assignment", shift: generalRef,
  startAt: `${date}T03:30:00.000Z`, endAt: `${date}T12:30:00.000Z`, overrideId: null, holiday: null,
});
const nextDate = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const aaravDays = WEEK.map((date) =>
  date === "2026-12-04"
    ? { ...generalDay(date), source: "override", shift: nightRef, startAt: `${date}T16:30:00.000Z`, endAt: `${nextDate(date)}T00:30:00.000Z`, overrideId: override.id }
    : generalDay(date),
);
const ishitaDays = WEEK.map((date) => ({ ...generalDay(date), source: "default" }));
const roster = {
  view: "week", from: WEEK[0], to: WEEK[6], today: "2026-12-02", weeklyOff: "not_configured", page: 1, pageSize: 50, total: 2,
  rows: [
    { employee: { id: PEOPLE.aarav.employeeId, code: PEOPLE.aarav.code, name: PEOPLE.aarav.name, departmentName: DEPARTMENTS.engineering.name, branchName: BRANCHES.bengaluru.name }, canAssign: true, days: aaravDays },
    { employee: { id: PEOPLE.ishita.employeeId, code: PEOPLE.ishita.code, name: PEOPLE.ishita.name, departmentName: DEPARTMENTS.engineering.name, branchName: BRANCHES.pune.name }, canAssign: true, days: ishitaDays },
  ],
};

const schedule = {
  employeeId: PEOPLE.aarav.employeeId, date: "2026-12-02", status: "scheduled", missingReason: null, source: "assignment",
  overrideId: null, assignmentId: assignment.id, rotation: null,
  shift: { id: GENERAL_ID, code: "GENERAL", name: "General Shift", kind: "fixed", status: "active" },
  shiftVersionId: generalV1.id, zone: "Asia/Kolkata", zoneSource: "tenant",
  timing: { startTime: "09:00", endTime: "18:00", crossesMidnight: false },
  startAt: "2026-12-02T03:30:00.000Z", endAt: "2026-12-02T12:30:00.000Z", flexible: null, hours: generalV1.hours,
  thresholds: { graceInMinutes: 15, graceOutMinutes: null, halfDayMinutes: 240, fullDayMinutes: null, inheritedFields: ["graceOutMinutes", "fullDayMinutes"] },
  punchWindow: { earlyClockInMinutes: null, autoClockOutMinutes: null },
  holiday: { date: "2026-12-02", kind: "none", name: null, holidayId: null, calendarId: cuid("holiday-calendar:noida-2026"), calendarSource: "default" },
};

const lockedPeriod = apiError(
  "CONFLICT",
  "A one-day roster change on 4 Dec 2026 would change the attendance period 1 Dec 2026 – 31 Dec 2026, which is locked. Reopen the period first, or choose a date after it.",
  { field: "date" },
);
const stalePreview = apiError("CONFLICT", "The roster changed since this preview was made. Preview again before confirming.", { details: { stale: true } });

const singapore = {
  id: BRANCHES.singapore.id, name: BRANCHES.singapore.name, code: BRANCHES.singapore.code, legalEntityName: LEGAL_ENTITIES.singapore.name,
  timezone: "Asia/Singapore", timezoneFrom: "2026-12-07", today: null, history: [{ timezone: null, from: "2000-01-01", to: "2026-12-06" }],
};
const bengaluru = {
  id: BRANCHES.bengaluru.id, name: BRANCHES.bengaluru.name, code: BRANCHES.bengaluru.code, legalEntityName: LEGAL_ENTITIES.india.name,
  timezone: null, timezoneFrom: null, today: null, history: [],
};

export const SHIFT_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "branchTimezones.list": { 200: { example: { tenantTimezone: TENANT.timezone, today: TODAY, items: [bengaluru, singapore] } } },
  "branchTimezones.set": { 200: { example: singapore } },
  "shifts.list": { 200: { example: { items: [flexi, general, night] } } },
  "shifts.create": { 201: { example: newShift } },
  "shifts.get": { 200: { example: generalDetail } },
  "shifts.publishVersion": { 201: { example: generalDetail } },
  "shifts.history": { 200: { example: { items: [generalV2, generalV1] } } },
  "shifts.setStatus": { 200: { example: { shift: { ...night, status: "inactive", usage: { assignments: 0, defaults: 0, rosterOverrides: 0 } }, versions: [nightV1] } } },
  "rotations.list": { 200: { example: { items: [rotationPublished] } } },
  "rotations.create": { 201: { example: rotationDraft } },
  "rotations.get": { 200: { example: rotationPublished } },
  "rotations.update": { 200: { example: rotationDraft } },
  "rotations.publish": { 200: { example: { ...rotationPublished, assignments: 0 } } },
  "shiftDefaults.list": { 200: { example: { items: [puneDefault, companyDefault] } } },
  "shiftDefaults.set": { 200: { example: { items: [puneDefault, companyDefault] } } },
  "shiftDefaults.correct": { 200: { example: { items: [puneDefault, companyDefault] } } },
  "shiftDefaults.remove": { 200: { example: { items: [companyDefault] } } },
  "shiftDefaults.history": { 200: { example: { items: [
    { id: cuid("shift-default-audit:set"), action: "shift.default.set", at: "2026-12-07T09:00:00.000Z", actorUserId: cuid("user:hr"), recordId: companyDefault.id, diff: { effectiveFrom: { from: null, to: "2026-04-01" } } },
  ] } } },
  "roster.options": {
    200: {
      example: {
        today: TODAY,
        departments: [DEPARTMENTS.engineering, DEPARTMENTS.finance].map((d) => ({ id: d.id, name: d.name })),
        branches: [BRANCHES.bengaluru, BRANCHES.pune].map((b) => ({ id: b.id, name: b.name })),
        shifts: [flexi, general, night].map((shift) => ({ id: shift.id, code: shift.code, name: shift.name })),
        rotations: [{ id: ROTATION_ID, name: rotationPublished.name, cycleDays: 7 }],
      },
    },
  },
  "roster.get": { 200: { example: roster } },
  "roster.me": {
    200: {
      example: {
        today: "2026-12-02", view: "week", from: WEEK[0], to: WEEK[6],
        current: {
          source: "assignment", kind: "fixed", name: "General shift", rotation: null,
          timing: { startTime: "09:00", endTime: "18:00", crossesMidnight: false }, workingMinutes: 480, breakMinutes: 60,
          effectiveFrom: "2026-01-01", effectiveTo: null,
        },
        upcoming: null,
        days: WEEK.map((date, index) => ({
          date, status: index < 5 ? "scheduled" : "missing", shift: index < 5 ? { name: "General shift", kind: "fixed" } : null,
          timing: index < 5 ? { startTime: "09:00", endTime: "18:00", crossesMidnight: false } : null,
          rotationName: null, adjusted: false, holiday: null,
        })),
      },
    },
  },
  "roster.schedule": { 200: { example: schedule } },
  "rosterAssignments.table": {
    200: {
      example: {
        today: "2026-12-02", page: 1, pageSize: 50, total: 2,
        rows: [
          { employee: { id: PEOPLE.aarav.employeeId, code: PEOPLE.aarav.code, name: PEOPLE.aarav.name, departmentName: DEPARTMENTS.engineering.name, branchName: BRANCHES.bengaluru.name },
            canAssign: true, status: "active", assignment: { id: assignment.id, shift: generalRef, rotation: null, effectiveFrom: "2026-05-04", effectiveTo: null },
            shown: { kind: "shift", id: GENERAL_ID, code: "GENERAL", name: "General Shift", timing: { startTime: "09:00", endTime: "18:00", crossesMidnight: false } } },
          { employee: { id: PEOPLE.priya.employeeId, code: PEOPLE.priya.code, name: PEOPLE.priya.name, departmentName: DEPARTMENTS.humanResources.name, branchName: BRANCHES.bengaluru.name },
            canAssign: true, status: "unassigned", assignment: null,
            shown: { kind: "default", id: GENERAL_ID, code: "GENERAL", name: "General Shift", timing: { startTime: "09:00", endTime: "18:00", crossesMidnight: false } } },
        ],
      },
    },
  },
  "rosterAssignments.list": { 200: { example: { items: [assignment] } } },
  "rosterAssignments.create": { 201: { example: { items: [nextAssignment, endedAssignment] } } },
  "rosterAssignments.end": { 200: { example: { items: [endedAssignment] } } },
  "rosterAssignments.cancel": { 200: { example: { items: [assignment] } } },
  "rosterOverrides.list": { 200: { example: { items: [override] } } },
  "rosterOverrides.create": { 201: { example: override }, 409: { examples: { locked: { summary: "The day is in a locked attendance period", value: lockedPeriod } } } },
  "rosterOverrides.update": { 200: { example: { ...override, shift: null, off: true, reason: "Swapped with a colleague", updatedBy: HR } } },
  "rosterBulk.previewFilter": { 200: { example: preview } },
  "rosterBulk.confirmFilter": { 201: { example: confirmed }, 409: { examples: { stale: { summary: "The roster changed since the preview", value: stalePreview } } } },
  "rosterBulk.previewCsv": { 200: { example: csvPreview } },
  "rosterBulk.confirmCsv": { 201: { example: confirmed } },
};

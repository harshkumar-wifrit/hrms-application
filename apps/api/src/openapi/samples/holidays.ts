// Holiday calendars (spec 48). The company's calendars are its own configuration: the dates and names below are
// fictional examples for the synthetic company in world.ts, not anyone's holiday policy.
import type { ResponseSample } from "../response-samples.js";
import { CSV_BOM, csvRow } from "../../lib/csv.js";
import { apiError } from "./errors.js";
import { BRANCHES, DEPARTMENTS, DESIGNATIONS, LEGAL_ENTITIES, PEOPLE, TODAY, cuid } from "./world.js";

const NOIDA_2027 = cuid("holiday-calendar:noida-2027");
const BLR_2027 = cuid("holiday-calendar:blr-2027");
const NOIDA_2028 = cuid("holiday-calendar:noida-2028");
const REPUBLIC_DAY = cuid("holiday:2027-01-26");
const LABOUR_DAY = cuid("holiday:2027-05-01");
const RESTRICTED = cuid("holiday:2027-12-25");
const PICK = cuid("pick:aarav:2027-12-25");
const PICKED_AT = "2026-12-02T05:30:00.000Z";

const holidays = [
  { id: REPUBLIC_DAY, calendarId: NOIDA_2027, date: "2027-01-26", name: "Republic Day", kind: "mandatory", note: "Observed at every office", activePicks: 0 },
  { id: LABOUR_DAY, calendarId: NOIDA_2027, date: "2027-05-01", name: "Example Holiday", kind: "mandatory", note: null, activePicks: 0 },
  { id: RESTRICTED, calendarId: NOIDA_2027, date: "2027-12-25", name: "Example Restricted Holiday", kind: "optional", note: null, activePicks: 1 },
];
const defaultAssignment = {
  id: cuid("holiday-assignment:noida-2027:default"), calendarId: NOIDA_2027, branchId: null, branchName: null,
  effectiveFrom: "2027-01-01", effectiveTo: "2027-12-31", active: true,
};
const branchAssignment = {
  id: cuid("holiday-assignment:blr-2027:blr"), calendarId: BLR_2027, branchId: BRANCHES.bengaluru.id, branchName: BRANCHES.bengaluru.name,
  effectiveFrom: "2027-01-01", effectiveTo: "2027-12-31", active: false,
};
const calendar = {
  id: NOIDA_2027, name: "Noida Holiday Calendar 2027", year: 2027, optionalAllowance: 2, status: "published", isDefault: true,
  copiedFromId: null, publishedAt: "2026-11-20T06:00:00.000Z", holidays, assignments: [defaultAssignment],
};
const draft = { ...calendar, status: "draft", isDefault: false, publishedAt: null, holidays: [], assignments: [] };
const pick = {
  id: PICK, employeeId: PEOPLE.aarav.employeeId, holidayId: RESTRICTED, holidayName: "Example Restricted Holiday", calendarId: NOIDA_2027,
  date: "2027-12-25", status: "active", pickedAt: PICKED_AT, cancelledAt: null, cancelReason: null,
};
const csvRows = [
  { rowNumber: 2, date: "2027-01-26", name: "Republic Day", kind: "mandatory", note: null },
  { rowNumber: 3, date: "2027-05-01", name: "Example Holiday", kind: "mandatory", note: null },
];
const lockedPeriod = apiError(
  "CONFLICT",
  "Adding a holiday on 26 Jan 2027 would change the attendance period 1 Jan 2027 – 31 Jan 2027, which is locked. Reopen the period first, or choose an open date.",
  { field: "date" },
);
const allowanceUsed = apiError("CONFLICT", "You have used all 2 optional holidays allowed for 2027", {
  field: "holidayId",
  details: { allowance: 2, used: 2 },
});

export const HOLIDAY_SAMPLES: Record<string, Record<string, ResponseSample>> = {
  "holidays.options": {
    200: {
      example: {
        today: TODAY,
        branches: [BRANCHES.bengaluru, BRANCHES.pune].map((b) => ({ id: b.id, name: b.name, code: b.code, status: "active", legalEntityName: LEGAL_ENTITIES.india.name })),
        departments: [DEPARTMENTS.engineering, DEPARTMENTS.finance].map((d) => ({ id: d.id, name: d.name })),
        designations: [DESIGNATIONS.softwareEngineer].map((d) => ({ id: d.id, name: d.name })),
      },
    },
  },
  "holidays.listCalendars": {
    200: {
      example: {
        year: 2027,
        items: [
          { id: BLR_2027, name: "Bengaluru Holiday Calendar 2027", year: 2027, status: "draft", optionalAllowance: 2, mandatoryCount: 12, optionalCount: 6, isDefault: false, branches: [{ id: BRANCHES.bengaluru.id, name: BRANCHES.bengaluru.name }] },
          { id: NOIDA_2027, name: "Noida Holiday Calendar 2027", year: 2027, status: "published", optionalAllowance: 2, mandatoryCount: 2, optionalCount: 1, isDefault: true, branches: [] },
        ],
        coverage: { defaultCoversYear: true, uncoveredBranches: [] },
      },
    },
  },
  "holidays.createCalendar": { 201: { example: { item: draft } }, 409: { examples: { duplicate: { summary: "Same name and year", value: apiError("CONFLICT", "A calendar with that name already exists for that year") } } } },
  "holidays.getCalendar": { 200: { example: { item: calendar } } },
  "holidays.updateCalendar": {
    200: { example: { item: calendar } },
    409: { examples: { picks: { summary: "Lower allowance strands picks", value: apiError("CONFLICT", "Lowering the allowance to 1 would make 1 future optional-holiday pick of 1 employee invalid. Revoke those picks first.") } } },
  },
  "holidays.publishCalendar": {
    200: { example: { item: calendar } },
    409: {
      examples: {
        overlap: { summary: "The branch already has a published calendar", value: apiError("CONFLICT", "That branch already has \"Noida Holiday Calendar 2027\" from 1 Jan 2027 to 31 Dec 2027. End that assignment before publishing.", { field: "assignments" }) },
        locked: { summary: "Reaches a locked period", value: lockedPeriod },
      },
    },
  },
  "holidays.copyCalendar": {
    201: {
      example: {
        item: { ...draft, id: NOIDA_2028, name: "Noida Holiday Calendar 2028", year: 2028, copiedFromId: NOIDA_2027,
          holidays: holidays.map((h) => ({ ...h, id: cuid(`holiday:2028:${h.date}`), calendarId: NOIDA_2028, date: `2028${h.date.slice(4)}`, activePicks: 0 })) },
        skipped: [],
      },
    },
  },
  "holidays.addHoliday": { 201: { example: { item: holidays[0] } }, 409: { examples: { locked: { summary: "Date inside a locked attendance period", value: lockedPeriod } } } },
  "holidays.assignCalendar": { 201: { example: { item: branchAssignment } } },
  "holidays.listFuturePicks": {
    200: { example: { items: [{ id: PICK, date: "2027-12-25", holidayId: RESTRICTED, holidayName: "Example Restricted Holiday", employee: { id: PEOPLE.aarav.employeeId, name: PEOPLE.aarav.name, code: PEOPLE.aarav.code } }] } },
  },
  "holidays.previewImport": {
    200: {
      examples: {
        clean: { summary: "Every row valid", value: { calendarId: NOIDA_2027, totalRows: 2, validRows: 2, invalidRows: 0, rows: csvRows, issues: [], warnings: [], fingerprint: "c2FtcGxlLXByZXZpZXctZmluZ2VycHJpbnQtMjAyNwA" } },
        errors: {
          summary: "A bad date and a duplicate",
          value: {
            calendarId: NOIDA_2027, totalRows: 4, validRows: 2, invalidRows: 2, rows: csvRows,
            issues: [
              { rowNumber: 4, column: "date", message: "\"2027-02-30\" is not a valid date. Use YYYY-MM-DD (2027-01-26) or DD-MM-YYYY (26-01-2027)" },
              { rowNumber: 5, column: "date", message: "Duplicate: row 2 already has 26 Jan 2027" },
            ],
            warnings: [], fingerprint: "c2FtcGxlLXByZXZpZXctd2l0aC1yb3ctZXJyb3JzLTI",
          },
        },
      },
    },
  },
  "holidays.importTemplate": {
    200: {
      example:
        CSV_BOM +
        csvRow(["date", "name", "kind", "note"]) +
        csvRow(["2027-01-26", "Republic Day", "mandatory", null]) +
        csvRow(["2027-08-15", "Independence Day", "mandatory", null]) +
        csvRow(["2027-10-02", "Gandhi Jayanti", "mandatory", null]) +
        csvRow(["2027-12-25", "Christmas", "optional", null]),
    },
  },
  "holidays.exportCalendar": {
    200: {
      example: CSV_BOM + csvRow(["date", "name", "kind", "note"]) + holidays.map((h) => csvRow([h.date, h.name, h.kind, h.note])).join(""),
    },
  },
  "holidays.confirmImport": {
    200: { example: { imported: 2, calendar } },
    409: { examples: { stale: { summary: "Calendar changed since the preview", value: apiError("CONFLICT", "The calendar or the file changed since the preview. Preview the file again before importing.") } } },
  },
  "holidays.updateHoliday": { 200: { example: { item: holidays[0] } }, 409: { examples: { picked: { summary: "Employees picked it", value: apiError("CONFLICT", "1 employee has picked this holiday. Revoke those picks before moving it.", { field: "date", details: { picks: 1 } }) } } } },
  "holidays.removeHoliday": { 409: { examples: { picked: { summary: "Employees picked it", value: apiError("CONFLICT", "1 employee has picked this holiday. Revoke those picks before removing it.", { details: { picks: 1 } }) } } } },
  "holidays.endAssignment": { 200: { example: { item: { ...defaultAssignment, effectiveTo: "2027-08-14" } } } },
  "holidays.revokePick": { 200: { example: { item: { ...pick, status: "revoked", cancelledAt: "2026-12-03T09:00:00.000Z", cancelReason: "The holiday moved to another date" } } } },
  "holidays.myCalendar": {
    200: {
      example: {
        year: 2027,
        today: TODAY,
        segments: [{ calendarId: NOIDA_2027, calendarName: "Noida Holiday Calendar 2027", source: "default", from: "2027-01-01", to: "2027-12-31" }],
        holidays: [
          { holidayId: REPUBLIC_DAY, calendarId: NOIDA_2027, date: "2027-01-26", name: "Republic Day", kind: "mandatory", note: "Observed at every office", pickId: null, canPick: false, canCancel: false, unavailableReason: null },
          { holidayId: RESTRICTED, calendarId: NOIDA_2027, date: "2027-12-25", name: "Example Restricted Holiday", kind: "optional", note: null, pickId: PICK, canPick: false, canCancel: true, unavailableReason: null },
        ],
        entitlement: { year: 2027, asOf: "2027-01-01", calendarId: NOIDA_2027, allowance: 2, eligible: true, consumed: 0, reserved: 1, remaining: 1, dateSpecific: false },
        picks: [pick],
      },
    },
  },
  "holidays.myUpcoming": { 200: { example: { items: [{ date: "2027-01-26", name: "Republic Day", kind: "holiday" }, { date: "2027-12-25", name: "Example Restricted Holiday", kind: "optional_picked" }] } } },
  "holidays.pick": { 201: { example: { item: pick } }, 409: { examples: { allowance: { summary: "Allowance used", value: allowanceUsed } } } },
  "holidays.cancelPick": { 200: { example: { item: { ...pick, status: "cancelled", cancelledAt: "2026-12-03T09:00:00.000Z" } } } },
};

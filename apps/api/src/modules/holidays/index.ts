// The holidays module's public surface (spec 48, PRD §14 "modules talk through services"). Attendance (spec 53), leave
// (spec 60) and approvals (spec 38's working-calendar SLA, later) import from HERE and never read the holiday tables.
//
//   holidayFor(employeeId, date)          → { kind: "holiday" | "optional_picked" | "none", name, calendarId, … }
//   holidaysBetween(employeeId, from, to) → one answer per date, a fixed number of queries for the whole range
//   onHolidayChanged(listener)            → the `holiday.changed` hook (at-least-once; listeners must be idempotent)
//
// An answer with `calendarId: null` means no published calendar applies: holidays are NOT CONFIGURED for that employee
// and day — attendance must not read it as a verified working day. Weekly offs are not holidays (spec 50).
//
// Spec 38 note: the approval SLA clock still runs on calendar hours. A working-calendar SLA needs weekly offs, working
// hours and shifts as well (specs 49–50); when those exist the SLA scan calls `holidaysBetween` for the approver — this
// module does not change spec 38's behaviour by itself.
export { holidayFor, holidaysBetween, type HolidayAnswer, type HolidayAnswerKind } from "./holiday-resolution.js";
export { onHolidayChanged, HOLIDAY_CHANGED_JOB_TYPE, type HolidayChangedEvent, type HolidayChangedListener } from "./holiday-events.js";
export { getOptionalEntitlement, type OptionalEntitlement } from "./optional-picks.js";

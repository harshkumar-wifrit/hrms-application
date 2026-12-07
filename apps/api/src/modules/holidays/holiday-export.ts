// CSV export of a holiday calendar, and the two downloadable import templates (spec 48). Every file has the columns the
// import reads, `date,name,kind,note`, in the first row, and nothing else: no comment lines, no metadata. An exported
// file therefore imports into another calendar of the same year unchanged, and instructions live in the application
// (the import dialog), not in the file.
//
// Written with the shared export writer (`lib/csv.ts`): UTF-8 with a byte-order mark (Excel then reads non-ASCII
// names correctly; the import parser drops the mark), RFC 4180 quoting, and formula neutralisation: a name or note
// starting with `=`, `+`, `-`, `@`, tab or CR is written with a leading apostrophe so a spreadsheet shows it as text
// instead of running it. The import does NOT remove that apostrophe (see the round-trip limitation in the docs): an
// apostrophe may be legitimate data, so the import never changes a value it was given. Only the calendar's own
// holidays are written: never employees' optional-holiday picks.
import { HOLIDAY_IMPORT_HEADERS, HOLIDAY_IMPORT_OPTIONAL_HEADERS } from "@hrms/shared";
import { CSV_BOM, csvRow } from "../../lib/csv.js";
import { isoDateOf } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { assertHolidayManager, type HolidayAdminContext } from "./optional-picks.js";

export type CsvFile = { fileName: string; csv: string };

const COLUMNS = [...HOLIDAY_IMPORT_HEADERS, ...HOLIDAY_IMPORT_OPTIONAL_HEADERS];

/** A file-name-safe ASCII slug of a calendar name: "Noida Holiday Calendar 2027" → "noida-holiday-calendar-2027". */
const slugOf = (name: string): string =>
  name
    .normalize("NFKD")
    .replace(/[^\x20-\x7e]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");

export const exportFileName = (name: string, year: number): string => {
  const slug = slugOf(name) || "holiday-calendar";
  const base = slug.startsWith("holiday-calendar") ? slug : `holiday-calendar-${slug}`;
  return `${base.endsWith(`-${year}`) ? base : `${base}-${year}`}.csv`;
};

/**
 * Every holiday of the calendar by date, in the import's columns. A calendar with no holidays exports the header row
 * alone. Another tenant's calendar is a 404.
 */
export const exportCalendarCsv = async (ctx: HolidayAdminContext, calendarId: string): Promise<CsvFile> => {
  assertHolidayManager(ctx.access);
  const calendar = await tenantPrisma.holidayCalendar.findUnique({ where: { id: calendarId }, select: { name: true, year: true } });
  if (!calendar) throw new AppError(404, "NOT_FOUND", "Holiday calendar not found");
  const holidays = await tenantPrisma.holiday.findMany({
    where: { calendarId },
    select: { date: true, name: true, kind: true, note: true },
    orderBy: [{ date: "asc" }, { name: "asc" }],
  });
  const csv = CSV_BOM + csvRow(COLUMNS) + holidays.map((h) => csvRow([isoDateOf(h.date), h.name, h.kind, h.note])).join("");
  return { fileName: exportFileName(calendar.name, calendar.year), csv };
};

/** The blank template: the header row only, for HR to enter the company's approved holidays. */
export const blankTemplateCsv = (ctx: HolidayAdminContext, year: number): CsvFile => {
  assertHolidayManager(ctx.access);
  return { fileName: `holiday-calendar-template-${year}.csv`, csv: CSV_BOM + csvRow(COLUMNS) };
};

/**
 * Illustrative sample rows for `year`: fixed-date national holidays only, because movable festivals change date every
 * year. The names are examples, not anyone's holiday policy; the application labels the download as illustrative.
 */
const SAMPLES: readonly { monthDay: string; name: string; kind: "mandatory" | "optional" }[] = [
  { monthDay: "01-26", name: "Republic Day", kind: "mandatory" },
  { monthDay: "08-15", name: "Independence Day", kind: "mandatory" },
  { monthDay: "10-02", name: "Gandhi Jayanti", kind: "mandatory" },
  { monthDay: "12-25", name: "Christmas", kind: "optional" },
];

export const sampleTemplateCsv = (ctx: HolidayAdminContext, year: number): CsvFile => {
  assertHolidayManager(ctx.access);
  const rows = SAMPLES.map((s) => csvRow([`${year}-${s.monthDay}`, s.name, s.kind, null]));
  return { fileName: `holiday-calendar-sample-${year}.csv`, csv: CSV_BOM + csvRow(COLUMNS) + rows.join("") };
};

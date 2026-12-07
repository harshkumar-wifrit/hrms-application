// CSV import of a calendar's holidays (spec 48 on spec 41): `date,name,kind[,note]`, previewed with row errors, then
// confirmed. It reuses spec 41's parser (`parseImportCsv`: the 5 MB cap, UTF-8 / Windows-1252 decoding, RFC 4180
// quoting, `#` comment lines, header checks) and its row-error shape (`{ rowNumber, column, message }`).
//
// Unlike the employee import it stages nothing: a holiday file is at most one year of rows and holds no personal data,
// so the preview validates in memory and answers with a FINGERPRINT of the file and of the calendar as it stood. The
// confirm sends the same file and that fingerprint; under the calendar's exclusive lock it validates again against the
// current state and refuses (409) when the fingerprint no longer matches, so a calendar changed since the preview is
// never imported into blind. All or nothing: one invalid row and nothing is written. Never overwrites a holiday, never
// publishes a draft. On a published calendar each date is lock-checked and one `holiday.changed` covers the import.
import { createHash } from "node:crypto";
import {
  HOLIDAY_IMPORT_HEADERS,
  HOLIDAY_IMPORT_MAX_ROWS,
  HOLIDAY_IMPORT_OPTIONAL_HEADERS,
  HOLIDAY_KINDS,
  HOLIDAY_NAME_MAX,
  HOLIDAY_NOTE_MAX,
  type HolidayImportIssue,
  type HolidayImportPreview,
  type HolidayImportRow,
  type HolidayKind,
} from "@hrms/shared";
import { dateOfIso, isoDateOf } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { parseImportCsv } from "../core-hr/import-csv.js";
import { audit, effectOnDates, getCalendar, lockProblemOn, openCalendar, type CalendarRow, type CalendarView } from "./calendar-service.js";
import { formatDay, isIsoDate, normalizeImportDate, yearOf } from "./holiday-dates.js";
import { assertHolidayManager, type HolidayAdminContext } from "./optional-picks.js";

type Tx = TenantTransactionClient;
type ParsedFile = { rows: { rowNumber: number; values: Record<string, string> }[]; warnings: string[] };
type Validated = { rows: HolidayImportRow[]; issues: HolidayImportIssue[]; fingerprint: string };

const invalid = (message: string, details?: Record<string, unknown>): AppError => new AppError(400, "VALIDATION_ERROR", message, undefined, details);
const lower = (value: string): string => value.toLocaleLowerCase("en-US");

const parseFile = (buffer: Buffer): ParsedFile => {
  const csv = parseImportCsv(buffer);
  const headers = csv.headers.map(lower);
  const known = new Set<string>([...HOLIDAY_IMPORT_HEADERS, ...HOLIDAY_IMPORT_OPTIONAL_HEADERS]);
  const missing = HOLIDAY_IMPORT_HEADERS.filter((h) => !headers.includes(h));
  const unknown = csv.headers.filter((h) => !known.has(lower(h)));
  if (missing.length || unknown.length) {
    throw invalid(
      [
        ...(missing.length ? [`Missing required columns: ${missing.join(", ")}.`] : []),
        ...(unknown.length ? [`Unknown columns: ${unknown.join(", ")}. Use date, name, kind and optionally note.`] : []),
      ].join(" "),
    );
  }
  if (csv.rows.length === 0) throw invalid("The CSV has no holiday rows.");
  if (csv.rows.length > HOLIDAY_IMPORT_MAX_ROWS) throw invalid(`A calendar holds one year: at most ${HOLIDAY_IMPORT_MAX_ROWS} rows.`);
  // Headers match without regard to case; values are read by the lower-case name.
  const rows = csv.rows.map(({ rowNumber, values }) => ({
    rowNumber,
    values: Object.fromEntries(Object.entries(values).map(([key, value]) => [lower(key), value])),
  }));
  return { rows, warnings: csv.warnings };
};

const validate = async (tx: Tx, ctx: HolidayAdminContext, calendar: CalendarRow, buffer: Buffer, parsed: ParsedFile): Promise<Validated> => {
  const existing = await tx.holiday.findMany({
    where: { calendarId: calendar.id },
    select: { id: true, date: true, name: true, kind: true, note: true },
    orderBy: { id: "asc" },
  });
  const existingOn = new Map(existing.map((h) => [isoDateOf(h.date), h.name]));
  const issues: HolidayImportIssue[] = [];
  const rows: HolidayImportRow[] = [];
  const seen = new Map<string, number>();

  for (const { rowNumber, values } of parsed.rows) {
    const rowIssues: HolidayImportIssue[] = [];
    const issue = (column: string, message: string) => rowIssues.push({ rowNumber, column, message });
    // Values are stored exactly as given: no apostrophe is removed (see holiday-export.ts on formula protection).
    const raw = (values.date ?? "").trim();
    const date = normalizeImportDate(raw) ?? raw;
    const name = (values.name ?? "").trim();
    const kindRaw = lower((values.kind ?? "").trim());
    const note = (values.note ?? "").trim();

    if (!raw) issue("date", "Enter the date as YYYY-MM-DD, for example 2027-01-26");
    else if (!isIsoDate(date)) issue("date", `"${raw}" is not a valid date. Use YYYY-MM-DD (2027-01-26) or DD-MM-YYYY (26-01-2027)`);
    else if (yearOf(date) !== calendar.year) issue("date", `The date must be in ${calendar.year}, the calendar's year`);
    if (!name) issue("name", "Name the holiday");
    else if (name.length > HOLIDAY_NAME_MAX) issue("name", `At most ${HOLIDAY_NAME_MAX} characters`);
    if (!(HOLIDAY_KINDS as readonly string[]).includes(kindRaw)) issue("kind", `Use "mandatory" or "optional"${kindRaw ? `, not "${values.kind}"` : ""}`);
    if (note.length > HOLIDAY_NOTE_MAX) issue("note", `At most ${HOLIDAY_NOTE_MAX} characters`);

    if (rowIssues.length === 0) {
      const first = seen.get(date);
      if (first !== undefined) {
        issue("date", `Duplicate: row ${first} already has ${formatDay(date)}`);
      } else {
        seen.set(date, rowNumber);
        const taken = existingOn.get(date);
        if (taken !== undefined) {
          issue("date", `${formatDay(date)} is already "${taken}" in this calendar; holidays are never overwritten`);
        } else {
          const locked = await lockProblemOn(tx, ctx, calendar, date, "Importing a holiday");
          if (locked) issue("date", locked);
        }
      }
    }
    if (rowIssues.length > 0) issues.push(...rowIssues);
    else rows.push({ rowNumber, date, name, kind: kindRaw as HolidayKind, note: note || null });
  }

  // The file and the calendar as they stood: a change to either between preview and confirm changes this.
  const hash = createHash("sha256");
  hash.update(createHash("sha256").update(buffer).digest("hex"));
  hash.update(JSON.stringify([calendar.id, calendar.status, calendar.year, existing.map((h) => [h.id, isoDateOf(h.date), h.kind, h.name, h.note])]));
  return { rows, issues, fingerprint: hash.digest("base64url") };
};

const toPreview = (calendarId: string, parsed: ParsedFile, v: Validated): HolidayImportPreview => {
  const invalidRows = new Set(v.issues.map((i) => i.rowNumber)).size;
  return {
    calendarId,
    totalRows: parsed.rows.length,
    validRows: parsed.rows.length - invalidRows,
    invalidRows,
    rows: v.rows,
    issues: v.issues,
    warnings: parsed.warnings,
    fingerprint: v.fingerprint,
  };
};

/** Validates the file against the calendar. Writes nothing (one transaction, for one consistent view of the calendar). */
export const previewHolidayImport = async (ctx: HolidayAdminContext, calendarId: string, buffer: Buffer): Promise<HolidayImportPreview> => {
  assertHolidayManager(ctx.access);
  const parsed = parseFile(buffer);
  return tenantTransaction(async (tx) => {
    const calendar = await tx.holidayCalendar.findUnique({
      where: { id: calendarId },
      select: { id: true, name: true, year: true, optionalAllowance: true, status: true },
    });
    if (!calendar) throw new AppError(404, "NOT_FOUND", "Holiday calendar not found");
    return toPreview(calendarId, parsed, await validate(tx, ctx, calendar, buffer, parsed));
  });
};

/** Imports every row of a previewed file, or nothing. */
export const confirmHolidayImport = async (
  ctx: HolidayAdminContext,
  calendarId: string,
  buffer: Buffer,
  fingerprint: string,
): Promise<{ imported: number; calendar: CalendarView }> => {
  assertHolidayManager(ctx.access);
  const parsed = parseFile(buffer);
  const imported = await tenantTransaction(async (tx) => {
    const calendar = await openCalendar(tx, ctx, calendarId);
    const v = await validate(tx, ctx, calendar, buffer, parsed);
    if (v.fingerprint !== fingerprint) {
      throw new AppError(409, "CONFLICT", "The calendar or the file changed since the preview. Preview the file again before importing.");
    }
    if (v.issues.length > 0) throw invalid("Fix the rows with errors and preview again; nothing was imported.", { issues: v.issues.slice(0, 200) });

    const effect = await effectOnDates(tx, ctx, calendar, v.rows.map((r) => r.date), "Importing holidays");
    for (const row of v.rows) {
      const created = await tx.holiday.create({
        data: { tenantId: ctx.tenantId, calendarId, date: dateOfIso(row.date), name: row.name, kind: row.kind, note: row.note, createdBy: ctx.actorUserId },
      });
      await audit(tx, ctx, "holiday.created", "Holiday", created.id, {
        calendar: { from: null, to: calendar.name },
        date: { from: null, to: row.date },
        name: { from: null, to: row.name },
        kind: { from: null, to: row.kind },
        source: { from: null, to: "CSV import" },
      });
    }
    await audit(tx, ctx, "holiday.imported", "HolidayCalendar", calendarId, {
      holidays: { from: null, to: v.rows.length },
      fileRows: { from: null, to: parsed.rows.length },
    });
    await effect.notify("holiday_added");
    return v.rows.length;
  });
  return { imported, calendar: await getCalendar(ctx, calendarId) };
};

// Minimal CSV writer for exports (RFC 4180 quoting) with one addition: a cell that a spreadsheet would read as
// a formula is neutralised. An audit export is opened in Excel by someone who trusts it, and a value such as an
// employee name or a reason is typed by someone else — `=HYPERLINK(...)` must arrive as text, not run.

// A cell starting with one of these is treated as a formula by Excel, Sheets and LibreOffice; tab and CR also
// count because they can hide a following `=`.
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export const csvCell = (value: string | number | null | undefined): string => {
  if (value === null || value === undefined) return "";
  let text = String(value);
  // A plain negative number is data, not a formula.
  if (FORMULA_PREFIX.test(text) && !(typeof value === "number" && Number.isFinite(value))) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export const csvRow = (cells: readonly (string | number | null | undefined)[]): string => `${cells.map(csvCell).join(",")}\r\n`;

/** UTF-8 byte-order mark: without it Excel reads a UTF-8 file as the local code page and mangles non-ASCII names. */
export const CSV_BOM = "﻿";

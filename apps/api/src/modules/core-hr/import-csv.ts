import { AppError } from "../../lib/errors.js";

export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 5_000;

export type CsvDocument = {
  headers: string[];
  rows: Array<{ rowNumber: number; values: Record<string, string> }>;
  warnings: string[];
};

const invalidCsv = (message: string): AppError => new AppError(400, "VALIDATION_ERROR", message);

const decodeCsv = (buffer: Buffer): { text: string; warning?: string } => {
  if (buffer.byteLength > IMPORT_MAX_BYTES) throw invalidCsv("CSV files must be 5 MB or smaller.");
  let decoded: string;
  let warning: string | undefined;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    try {
      decoded = new TextDecoder("windows-1252", { fatal: true }).decode(buffer);
      warning = "This file was converted from Windows-1252 to UTF-8.";
    } catch {
      throw invalidCsv("The file encoding is not supported. Save it as UTF-8 or Windows-1252 CSV.");
    }
  }
  return { text: decoded.replace(/^\uFEFF/, ""), ...(warning ? { warning } : {}) };
};

/** RFC 4180 style parser: quoted commas, escaped quotes and embedded newlines are supported. */
const parseRecords = (text: string): string[][] => {
  const records: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let quoteClosed = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
        quoteClosed = true;
      }
      else cell += char;
    } else if (quoteClosed) {
      if (char === ",") {
        row.push(cell);
        cell = "";
        quoteClosed = false;
      } else if (char === "\n" || char === "\r") {
        if (char === "\r" && text[i + 1] === "\n") i += 1;
        row.push(cell);
        if (row.some((value) => value.trim() !== "")) records.push(row);
        row = [];
        cell = "";
        quoteClosed = false;
      } else throw invalidCsv("Unexpected characters after a closing quote.");
    } else if (char === '"') {
      if (cell.length) throw invalidCsv("A quote may only start at the beginning of a CSV field.");
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      if (row.some((value) => value.trim() !== "")) records.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (quoted) throw invalidCsv("The CSV contains an unclosed quoted field.");
  row.push(cell);
  if (row.some((value) => value.trim() !== "")) records.push(row);
  return records;
};

export const parseImportCsv = (buffer: Buffer): CsvDocument => {
  const decoded = decodeCsv(buffer);
  const records = parseRecords(decoded.text);
  let commentRows = 0;
  while (records[0]?.[0]?.trim().startsWith("#")) {
    records.shift();
    commentRows += 1;
  }
  const [headerRecord, ...dataRecords] = records;
  if (!headerRecord) throw invalidCsv("The CSV is empty.");
  const headers = headerRecord.map((header) => header.trim());
  if (headers.some((header) => !header)) throw invalidCsv("Every CSV column needs a header.");
  const normalized = headers.map((header) => header.toLocaleLowerCase("en-US"));
  if (new Set(normalized).size !== normalized.length) throw invalidCsv("CSV column headers must be unique.");
  if (dataRecords.length > IMPORT_MAX_ROWS) throw invalidCsv("CSV files may contain at most 5,000 data rows.");

  const rows = dataRecords.map((record, index) => {
    if (record.length !== headers.length) {
      throw invalidCsv(`Row ${index + 2} has ${record.length} columns; expected ${headers.length}.`);
    }
    return {
      rowNumber: index + commentRows + 2,
      values: Object.fromEntries(headers.map((header, column) => [header, record[column]!.trim()])),
    };
  });
  return { headers, rows, warnings: decoded.warning ? [decoded.warning] : [] };
};

/** Quote a CSV cell and neutralize spreadsheet formula prefixes in untrusted values. */
export const csvCell = (value: string | number | null | undefined): string => {
  let text = value == null ? "" : String(value);
  if (/^[\u0000-\u0020]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
};

export const csvLine = (values: readonly (string | number | null | undefined)[]): string => values.map(csvCell).join(",");

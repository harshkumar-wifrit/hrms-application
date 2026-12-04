import { describe, expect, it } from "vitest";
import { csvLine, IMPORT_MAX_BYTES, IMPORT_MAX_ROWS, parseImportCsv } from "./import-csv.js";

describe("parseImportCsv", () => {
  it("accepts a UTF-8 BOM, quoted commas, escaped quotes, embedded newlines and blank lines", () => {
    const parsed = parseImportCsv(Buffer.from('\uFEFFcode,name,note\r\nE-1,"Doe, Jane","said ""hello""\nagain"\r\n\r\n'));
    expect(parsed.headers).toEqual(["code", "name", "note"]);
    expect(parsed.rows).toEqual([{ rowNumber: 2, values: { code: "E-1", name: "Doe, Jane", note: 'said "hello"\nagain' } }]);
    expect(parsed.warnings).toEqual([]);
  });

  it("converts Windows-1252 and reports the conversion", () => {
    const parsed = parseImportCsv(Buffer.from([0x6e, 0x61, 0x6d, 0x65, 0x0a, 0x22, 0x4a, 0xf6, 0x72, 0x67, 0x22]));
    expect(parsed.rows[0]?.values.name).toBe("Jörg");
    expect(parsed.warnings).toContain("This file was converted from Windows-1252 to UTF-8.");
  });

  it("accepts template note rows before the header and preserves logical row numbers", () => {
    const parsed = parseImportCsv(Buffer.from('"# Employee CSV template"\r\n"# Dates use YYYY-MM-DD"\r\ncode,name\r\nE-1,Jane'));
    expect(parsed.headers).toEqual(["code", "name"]);
    expect(parsed.rows[0]).toEqual({ rowNumber: 4, values: { code: "E-1", name: "Jane" } });
  });

  it("rejects duplicate headers, malformed quotes, uneven rows and oversize files", () => {
    for (const csv of ["code,Code\na,b", 'name\n"unclosed', 'name\n"x"oops', "a,b\n1"]) {
      expect(() => parseImportCsv(Buffer.from(csv))).toThrow();
    }
    expect(() => parseImportCsv(Buffer.alloc(IMPORT_MAX_BYTES + 1))).toThrow(/5 MB/);
  });

  it("caps data rows at 5,000", () => {
    const csv = `code\n${Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, i) => `E${i}`).join("\n")}`;
    expect(() => parseImportCsv(Buffer.from(csv))).toThrow(/5,000/);
  });

  it("quotes output and neutralizes spreadsheet formulas", () => {
    expect(csvLine(["=1+1", "  @SUM(A1)", "Doe, Jane", 'said "hi"', null])).toBe('"\'=1+1","\'  @SUM(A1)","Doe, Jane","said ""hi""",""');
  });
});

// Spec 36: a file's first bytes must agree with the type it was uploaded as.
import { describe, expect, it } from "vitest";
import { matchesDeclaredType } from "./file-signature.js";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const ZIP_HEADER = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

describe("matchesDeclaredType", () => {
  it("accepts each allowed type's real signature", () => {
    expect(matchesDeclaredType(Buffer.from("%PDF-1.7\n..."), "application/pdf")).toBe(true);
    expect(matchesDeclaredType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), "image/png")).toBe(true);
    expect(matchesDeclaredType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), "image/jpeg")).toBe(true);
    expect(matchesDeclaredType(Buffer.concat([ZIP_HEADER, Buffer.from("....word/document.xml")]), DOCX)).toBe(true);
  });

  it("refuses a renamed file", () => {
    expect(matchesDeclaredType(Buffer.from([0x4d, 0x5a, 0x90, 0x00]), "application/pdf")).toBe(false);
    expect(matchesDeclaredType(Buffer.from("%PDF-1.7"), "image/png")).toBe(false);
    // Any ZIP is not a Word document.
    expect(matchesDeclaredType(Buffer.concat([ZIP_HEADER, Buffer.from("payload.exe")]), DOCX)).toBe(false);
    expect(matchesDeclaredType(Buffer.alloc(0), "image/jpeg")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { AppError } from "../../lib/errors.js";
import { importCommitJobPayloadSchema, summarizeImportFailure } from "./import-commit-failure.js";

describe("NT-24 / PLT-009 import commit failure summary", () => {
  it("keeps the import's own row refusals, which name only a row number", () => {
    const summary = summarizeImportFailure(new AppError(409, "CONFLICT", "Row 12 no longer passes employee validation."));
    expect(summary).toBe("Row 12 no longer passes employee validation. Nothing was imported.");
  });

  it("keeps the import's fixed refusals", () => {
    expect(summarizeImportFailure(new AppError(409, "CONFLICT", "All rows must pass validation before an all-or-nothing import can commit."))).toContain(
      "all-or-nothing",
    );
  });

  it("replaces a field check that quotes a value from the file by the column it concerns", () => {
    const summary = summarizeImportFailure(new AppError(400, "VALIDATION_ERROR", "Code IMP-7 is already used in your company.", "code"));
    expect(summary).not.toContain("IMP-7");
    expect(summary).toContain("on the code column");
    expect(summary).toContain("Nothing was imported.");
  });

  it("never repeats an unknown refusal's text (it could name a person or a value)", () => {
    const summary = summarizeImportFailure(new AppError(409, "CONFLICT", "Manager Asha Rao was not found"));
    expect(summary).not.toContain("Asha");
  });

  it("never repeats a system error's message, which can quote the offending value", () => {
    const summary = summarizeImportFailure(new Error('duplicate key value violates unique constraint: Key (email)=(a@b.test) — PAN ABCDE1234F'), {
      maxAttempts: 5,
    });
    expect(summary).not.toMatch(/a@b\.test|ABCDE1234F|duplicate key/);
    expect(summary).toContain("after 5 attempts");
    expect(summary).toContain("Nothing was imported.");
  });

  it("the job payload names the batch, mode and confirming user, nothing else", () => {
    expect(importCommitJobPayloadSchema.parse({ batchId: "b1", mode: "partial", actorUserId: "u1", extra: "x" })).toEqual({
      batchId: "b1",
      mode: "partial",
      actorUserId: "u1",
    });
    expect(importCommitJobPayloadSchema.safeParse({ batchId: "b1", mode: "everything", actorUserId: "u1" }).success).toBe(false);
  });
});

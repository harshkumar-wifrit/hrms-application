import { describe, expect, it, vi } from "vitest";
import { redactForLogging } from "./log-redaction.js";
import { sensitiveFixtureRecord } from "../test-support/fixtures/field-protection.fixtures.js";

describe("redactForLogging", () => {
  it("redacts every registered protected field name, nested or not", () => {
    const record = sensitiveFixtureRecord();
    const result = redactForLogging({ event: "employee.viewed", record }) as Record<string, unknown>;

    const inner = result.record as Record<string, unknown>;
    expect(inner.salaryMonthly).toBe("[protected]");
    expect(inner.bankAccountNumber).toBe("[protected]");
    expect(inner.panNumber).toBe("[protected]");
    expect(inner.medicalNote).toBe("[protected]");
    expect(inner.disciplinaryNote).toBe("[protected]");
    // Not protected — passed through.
    expect(inner.name).toBe(record.name);
    expect(inner.id).toBe(record.id);
  });

  it("leaves no plaintext anywhere in the redacted output, including nested under console.log", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const record = sensitiveFixtureRecord({ salaryMonthly: "SECRET-85000", bankAccountNumber: "SECRET-ACCT" });

    console.log("employee viewed", redactForLogging({ record }));

    const printed = JSON.stringify(spy.mock.calls);
    expect(printed).not.toContain("SECRET-85000");
    expect(printed).not.toContain("SECRET-ACCT");
    spy.mockRestore();
  });

  it("redacts inside arrays", () => {
    const records = [sensitiveFixtureRecord({ salaryMonthly: "SECRET-1" }), sensitiveFixtureRecord({ salaryMonthly: "SECRET-2" })];
    const result = redactForLogging(records) as Record<string, unknown>[];
    expect(result.every((item) => item.salaryMonthly === "[protected]")).toBe(true);
  });

  it("passes non-object values through unchanged", () => {
    expect(redactForLogging("plain string")).toBe("plain string");
    expect(redactForLogging(42)).toBe(42);
    expect(redactForLogging(null)).toBe(null);
  });

  it("does not loop forever on a circular reference", () => {
    const circular: Record<string, unknown> = { name: "ok" };
    circular.self = circular;
    expect(() => redactForLogging(circular)).not.toThrow();
  });
});

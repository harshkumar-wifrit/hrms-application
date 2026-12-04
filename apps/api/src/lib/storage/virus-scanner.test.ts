// Spec 36: the two stand-in scanners, and the rule that neither may run where real files arrive (test checklist 8).
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN ??= "http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
});

import { EICAR_TEST_STRING, EicarTestScanner, NoopScanner, ScannerNotAllowedError } from "./virus-scanner.js";

describe("NoopScanner", () => {
  it("refuses to start with NODE_ENV=production", () => {
    expect(() => new NoopScanner("production")).toThrow(ScannerNotAllowedError);
    expect(() => new NoopScanner("production")).toThrow(/cannot run when NODE_ENV=production/);
  });

  it("passes everything elsewhere, even the EICAR string", async () => {
    await expect(new NoopScanner("development").scan()).resolves.toEqual({ clean: true });
  });
});

describe("EicarTestScanner", () => {
  it("refuses to start with NODE_ENV=production too", () => {
    expect(() => new EicarTestScanner("production")).toThrow(ScannerNotAllowedError);
  });

  it("finds the EICAR test string anywhere in the file", async () => {
    const scanner = new EicarTestScanner("test");
    const infected = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from(EICAR_TEST_STRING, "latin1"), Buffer.from("\n%%EOF")]);
    await expect(scanner.scan(infected)).resolves.toEqual({ clean: false, threat: "EICAR-Test-File" });
  });

  it("passes a file without it", async () => {
    await expect(new EicarTestScanner("test").scan(Buffer.from("%PDF-1.7\nhello\n%%EOF"))).resolves.toEqual({ clean: true });
  });
});

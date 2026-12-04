import { describe, expect, it } from "vitest";
import {
  getRequestContext,
  normalizeUserAgent,
  resolveCorrelationId,
  runAsJob,
  runWithRequestContext,
  setRequestIdentity,
} from "./request-context.js";

describe("resolveCorrelationId", () => {
  it("keeps a sensible inbound id so a request can be followed across services", () => {
    expect(resolveCorrelationId("req-2026-10-21_abc.1")).toBe("req-2026-10-21_abc.1");
  });

  it.each([undefined, "", "short", "has space in it", "<script>alert(1)</script>", "x".repeat(65)])(
    "replaces %j with a fresh id — an inbound value ends up in logs and headers",
    (inbound) => {
      const id = resolveCorrelationId(inbound);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(id).not.toBe(inbound);
    },
  );

  it("never hands out the same generated id twice", () => {
    expect(resolveCorrelationId(undefined)).not.toBe(resolveCorrelationId(undefined));
  });
});

describe("normalizeUserAgent", () => {
  it("trims, caps the length, and turns empty into null", () => {
    expect(normalizeUserAgent("  Mozilla/5.0  ")).toBe("Mozilla/5.0");
    expect(normalizeUserAgent("a".repeat(2000))).toHaveLength(512);
    expect(normalizeUserAgent("   ")).toBeNull();
    expect(normalizeUserAgent(undefined)).toBeNull();
  });
});

describe("request context", () => {
  it("is absent outside a request", () => {
    expect(getRequestContext()).toBeUndefined();
  });

  it("is visible to everything awaited inside it, and gone after", async () => {
    await runWithRequestContext({ ip: "203.0.113.7", userAgent: null, correlationId: "corr-12345678", source: "web" }, async () => {
      await Promise.resolve();
      expect(getRequestContext()?.ip).toBe("203.0.113.7");
    });
    expect(getRequestContext()).toBeUndefined();
  });

  it("learns who the caller is once a guard has verified them — informational only", () => {
    runWithRequestContext({ ip: null, userAgent: null, correlationId: "corr-12345678", source: "web" }, () => {
      setRequestIdentity({ tenantId: "t1", userId: "u1" });
      expect(getRequestContext()).toMatchObject({ tenantId: "t1", userId: "u1" });
    });
  });

  it("setRequestIdentity outside a request does nothing rather than throwing", () => {
    expect(() => setRequestIdentity({ userId: "u1" })).not.toThrow();
  });

  it("runAsJob marks the work source 'job', with no IP or user agent", () => {
    runAsJob(() => {
      expect(getRequestContext()).toMatchObject({ source: "job", ip: null, userAgent: null });
    });
  });
});

import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { getRequestContext } from "../lib/request-context.js";
import { CORRELATION_ID_HEADER, correlationId, requestContext } from "./request-context.js";

type FakeReq = { headers: Record<string, string>; ip?: string; path: string; correlationId?: string };

const fakeReq = (overrides: Partial<FakeReq> = {}): FakeReq => ({ headers: {}, ip: "203.0.113.7", path: "/api/x", ...overrides });
const asReq = (req: FakeReq) => Object.assign(req, { get: (name: string) => req.headers[name.toLowerCase()] }) as unknown as Request;

describe("correlationId middleware", () => {
  it("puts an id on the request and on the response", () => {
    const setHeader = vi.fn();
    const next = vi.fn();
    const req = asReq(fakeReq());

    correlationId()(req, { setHeader } as unknown as Response, next);

    expect(req.correlationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(setHeader).toHaveBeenCalledWith(CORRELATION_ID_HEADER, req.correlationId);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("keeps a well-formed id the caller sent and replaces a malformed one", () => {
    const keep = asReq(fakeReq({ headers: { "x-correlation-id": "trace-abc-12345" } }));
    correlationId()(keep, { setHeader: vi.fn() } as unknown as Response, vi.fn());
    expect(keep.correlationId).toBe("trace-abc-12345");

    const replace = asReq(fakeReq({ headers: { "x-correlation-id": "no good!" } }));
    correlationId()(replace, { setHeader: vi.fn() } as unknown as Response, vi.fn());
    expect(replace.correlationId).not.toBe("no good!");
  });
});

describe("requestContext middleware", () => {
  const run = (req: FakeReq): ReturnType<typeof getRequestContext> => {
    let seen: ReturnType<typeof getRequestContext>;
    requestContext()(asReq(req), {} as Response, () => {
      seen = getRequestContext();
    });
    return seen;
  };

  it("opens a context with the client's IP, user agent, correlation id and source web", () => {
    expect(run(fakeReq({ headers: { "user-agent": "Mozilla/5.0 Test" }, correlationId: "corr-12345678" }))).toMatchObject({
      ip: "203.0.113.7",
      userAgent: "Mozilla/5.0 Test",
      correlationId: "corr-12345678",
      source: "web",
    });
  });

  it("marks the biometric receiver's requests as source 'device'", () => {
    expect(run(fakeReq({ path: "/iclock/cdata" }))?.source).toBe("device");
    expect(run(fakeReq({ path: "/iclock" }))?.source).toBe("device");
    // A path that merely starts with the same letters is not the receiver.
    expect(run(fakeReq({ path: "/iclockwise" }))?.source).toBe("web");
  });

  it("records no IP rather than an empty string when the server cannot tell", () => {
    expect(run(fakeReq({ ip: undefined }))?.ip).toBeNull();
  });
});

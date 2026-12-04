import type { Request, Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../lib/errors.js";
import { errorHandler } from "./error-handler.js";

const run = (err: unknown, { correlationId, headersSent = false }: { correlationId?: string; headersSent?: boolean } = {}) => {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const next = vi.fn();
  errorHandler(err, { correlationId } as Request, { status, headersSent } as unknown as Response, next);
  return { json, status, next };
};

afterEach(() => vi.restoreAllMocks());

describe("errorHandler", () => {
  it("includes the correlation id in an application error's body (PRD API principle 7)", () => {
    const { status, json } = run(new AppError(403, "FORBIDDEN", "No"), { correlationId: "corr-12345678" });
    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ error: { code: "FORBIDDEN", message: "No", correlationId: "corr-12345678" } });
  });

  it("includes it on an unexpected error too, without leaking the cause", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { status, json } = run(new Error("db password is hunter2"), { correlationId: "corr-12345678" });
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ error: { code: "INTERNAL", message: "Something went wrong", correlationId: "corr-12345678" } });
  });

  it("keeps the field on a validation error", () => {
    const { json } = run(new AppError(400, "VALIDATION_ERROR", "Bad", "email"), { correlationId: "corr-12345678" });
    expect(json).toHaveBeenCalledWith({ error: { code: "VALIDATION_ERROR", message: "Bad", field: "email", correlationId: "corr-12345678" } });
  });

  it("hands the error on instead of writing JSON once a streamed response has started", () => {
    const err = new Error("boom half way through the export");
    const { status, next } = run(err, { headersSent: true });
    expect(status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(err);
  });
});

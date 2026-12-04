import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { DEFAULT_LOCK_TIMEOUT_MS, DEFAULT_MAX_ATTEMPTS, getJobDefinition, MAX_JOB_TIMEOUT_MS, registerJob, unregisterJob, type JobDefinition } from "./registry.js";

const TYPE = "registry-test.job";
afterEach(() => unregisterJob(TYPE));

const definition = (overrides: Partial<JobDefinition<z.ZodObject>> = {}): JobDefinition<z.ZodObject> => ({
  schema: z.object({ id: z.string() }),
  handler: async () => undefined,
  idempotent: true,
  timeoutMs: 1000,
  ...overrides,
});

describe("AU-14 registerJob", () => {
  it("stores the handler with the default attempt limit", () => {
    registerJob(TYPE, definition());
    expect(getJobDefinition(TYPE)).toMatchObject({ type: TYPE, maxAttempts: DEFAULT_MAX_ATTEMPTS, timeoutMs: 1000 });
  });

  it("keeps a handler's own attempt limit", () => {
    registerJob(TYPE, definition({ maxAttempts: 2 }));
    expect(getJobDefinition(TYPE)?.maxAttempts).toBe(2);
  });

  it("refuses a handler that does not declare itself idempotent", () => {
    expect(() => registerJob(TYPE, definition({ idempotent: false as never }))).toThrow("must declare idempotent: true");
    expect(() => registerJob(TYPE, { ...definition(), idempotent: undefined as never })).toThrow("must declare idempotent: true");
    expect(getJobDefinition(TYPE)).toBeUndefined();
  });

  it("refuses the same type twice", () => {
    registerJob(TYPE, definition());
    expect(() => registerJob(TYPE, definition())).toThrow(`Job type '${TYPE}' is already registered`);
  });

  it.each([0, -5, 1.5, MAX_JOB_TIMEOUT_MS + 1])("refuses a timeout of %s ms", (timeoutMs) => {
    expect(() => registerJob(TYPE, definition({ timeoutMs }))).toThrow(/timeoutMs/);
  });

  it.each([0, 21, 2.5])("refuses maxAttempts %s", (maxAttempts) => {
    expect(() => registerJob(TYPE, definition({ maxAttempts }))).toThrow(/maxAttempts/);
  });

  it.each(["", " ", " padded ", "x".repeat(101)])("refuses the type name %j", (type) => {
    expect(() => registerJob(type, definition())).toThrow(/job type must be/i);
  });

  it("keeps the stale-lock timeout longer than any handler may run, so a live job is never taken over", () => {
    expect(DEFAULT_LOCK_TIMEOUT_MS).toBeGreaterThan(MAX_JOB_TIMEOUT_MS);
  });
});

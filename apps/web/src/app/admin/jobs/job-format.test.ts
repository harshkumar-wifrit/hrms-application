import { describe, expect, it } from "vitest";
import type { WorkerHealth } from "@hrms/shared";
import { describeWorker } from "./job-format";

const health = (overrides: Partial<WorkerHealth> = {}): WorkerHealth => ({
  status: "ok",
  lastTickAt: "2026-10-22T10:00:00.000Z",
  workers: 1,
  queue: { waiting: 0, running: 0, dead: 0 },
  ...overrides,
});

describe("describeWorker", () => {
  it("says it is checking until the first answer, and unavailable if the check itself failed", () => {
    expect(describeWorker("loading")).toEqual({ tone: "unknown", text: "Checking the worker…" });
    expect(describeWorker("unavailable")).toEqual({ tone: "unknown", text: "Worker status unavailable." });
  });

  it("tells the operator how to start a worker when the API reports 503", () => {
    const line = describeWorker(null);
    expect(line.tone).toBe("down");
    expect(line.text).toContain("npm run worker");
  });

  it("treats a down status in the body the same way", () => {
    expect(describeWorker(health({ status: "down", workers: 0 })).tone).toBe("down");
  });

  it("counts workers and waiting jobs", () => {
    expect(describeWorker(health({ workers: 1 }))).toEqual({ tone: "ok", text: "1 worker reporting · nothing waiting." });
    expect(describeWorker(health({ workers: 2, queue: { waiting: 7, running: 1, dead: 0 } }))).toEqual({
      tone: "ok",
      text: "2 workers reporting · 7 waiting.",
    });
  });
});

import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireRunLock, runLockFile } from "./run-lock.js";

describe("integration run lock", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(tmpdir(), "hrms-run-lock-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("takes the lock and releases it", () => {
    const lock = acquireRunLock("embedded|a", dir);
    expect(fs.existsSync(lock.file)).toBe(true);
    lock.release();
    expect(fs.existsSync(lock.file)).toBe(false);
  });

  it("refuses while another live process holds the same database", () => {
    // The parent process (the vitest runner) is alive and is not this process.
    fs.writeFileSync(runLockFile("embedded|a", dir), JSON.stringify({ pid: process.ppid, key: "embedded|a", startedAt: "earlier" }));
    expect(() => acquireRunLock("embedded|a", dir)).toThrow(/Another integration run \(pid \d+/);
  });

  it("does not block a run against a different database", () => {
    fs.writeFileSync(runLockFile("embedded|a", dir), JSON.stringify({ pid: process.ppid, key: "embedded|a", startedAt: "earlier" }));
    const other = acquireRunLock("embedded|b", dir);
    other.release();
  });

  it("takes over a lock left by a run that is no longer running", () => {
    // Windows and Linux pids are multiples of 4 / small integers; this one is out of range for both.
    fs.writeFileSync(runLockFile("embedded|a", dir), JSON.stringify({ pid: 2_147_483_000, key: "embedded|a", startedAt: "long ago" }));
    const lock = acquireRunLock("embedded|a", dir);
    expect(JSON.parse(fs.readFileSync(lock.file, "utf8")).pid).toBe(process.pid);
    lock.release();
  });
});

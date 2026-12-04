// One integration run per test database at a time (spec 42 gate follow-up). A second run against the same database
// is not harmless: in embedded mode its start-up takes the first run's live server for one "left behind by a killed
// run" and stops it, and in both modes its global setup truncates every table under the first run's feet. The lock
// is a file created exclusively (`wx`) in the OS temp folder, keyed by the database, holding the owner's pid; a lock
// whose pid is no longer running is stale (a killed run) and is taken over.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export type RunLock = { file: string; release: () => void };

type LockBody = { pid: number; key: string; startedAt: string };

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists but belongs to someone else — still running.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

const readLock = (file: string): LockBody | null => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as LockBody;
  } catch {
    return null;
  }
};

export const runLockFile = (key: string, dir: string = tmpdir()): string =>
  path.join(dir, `hrms-integration-${createHash("sha256").update(key).digest("hex").slice(0, 16)}.lock`);

/**
 * Takes the lock for `key` or throws, naming the run that holds it. Released by `release()` (teardown) and, as a
 * backstop, when this process exits.
 */
export const acquireRunLock = (key: string, dir: string = tmpdir()): RunLock => {
  const file = runLockFile(key, dir);
  const body: LockBody = { pid: process.pid, key, startedAt: new Date().toISOString() };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(file, JSON.stringify(body), { flag: "wx" });
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        process.off("exit", release);
        if (readLock(file)?.pid === process.pid) fs.rmSync(file, { force: true });
      };
      process.on("exit", release);
      return { file, release };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const holder = readLock(file);
      if (holder && holder.pid !== process.pid && isRunning(holder.pid)) {
        throw new Error(
          `Another integration run (pid ${holder.pid}, started ${holder.startedAt}) is using this test database (${key}). ` +
            `Wait for it to finish — two runs against one database stop each other's server and truncate each other's data. ` +
            `If no such run exists, delete ${file}.`,
        );
      }
      // A killed run's lock (or an unreadable one): take it over.
      fs.rmSync(file, { force: true });
    }
  }
  throw new Error(`Could not take the integration run lock ${file}.`);
};

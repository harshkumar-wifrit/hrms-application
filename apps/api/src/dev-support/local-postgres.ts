// What the two local Postgres servers have in common (fix 06): the integration suite's (`test-support/embedded-db.ts`,
// fix 02) and the development database's (`dev-support/db-local.ts`). Each is described by a `LocalServer` — its own
// data directory, port and superuser — so neither can reach the other's files.
//
// Like the rest of `dev-support/` and `test-support/`, this is never part of the production build, and it must not
// import `embedded-postgres` at its top level: the integration workers load it (through `embedded-db.ts`) for the
// constants only.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import pg from "pg";

/** The Postgres major the dependency pin must provide: Neon's. RLS, FORCE, triggers and error classes depend on it. */
export const EXPECTED_PG_MAJOR = 18;

// Neon's default database is UTF8 with the builtin C.UTF-8 collation; match it so ordering agrees everywhere.
export const INITDB_FLAGS = ["--encoding=UTF8", "--locale=C", "--locale-provider=builtin", "--builtin-locale=C.UTF-8"];

/** One local server: where its data lives, where it listens, and the superuser `initdb` created. */
export type LocalServer = { dataDir: string; port: number; user: string; password: string };

export const canConnect = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
    socket.setTimeout(2000, () => {
      socket.destroy();
      resolve(false);
    });
  });

export const pgCtlPath = async (): Promise<string> => {
  const platform = process.platform === "win32" ? "windows" : process.platform;
  const mod = (await import(`@embedded-postgres/${platform}-${process.arch}`)) as { pg_ctl: string };
  return mod.pg_ctl;
};

/**
 * Bounds on a superuser connection, so an unresponsive server fails with an error instead of hanging the caller
 * forever: `connectionTimeoutMillis` covers connecting, `query_timeout` each query.
 */
export const SUPERUSER_CONNECT_TIMEOUT_MS = 10_000;
export const SUPERUSER_QUERY_TIMEOUT_MS = 30_000;

/** A client to the server's maintenance database as its superuser. */
export const superuserClient = (server: LocalServer, port = server.port): pg.Client => {
  const client = new pg.Client({
    host: "127.0.0.1",
    port,
    user: server.user,
    password: server.password,
    database: "postgres",
    connectionTimeoutMillis: SUPERUSER_CONNECT_TIMEOUT_MS,
    query_timeout: SUPERUSER_QUERY_TIMEOUT_MS,
  });
  client.on("error", () => undefined);
  return client;
};

/** Is the server answering on `port` the one that owns this data directory? (Needs the superuser's password.) */
export const isOurServer = async (server: LocalServer, port: number): Promise<boolean> => {
  const client = superuserClient(server, port);
  try {
    await client.connect();
    const { rows } = await client.query<{ data_directory: string }>("SHOW data_directory");
    const actual = path.resolve(rows[0]?.data_directory ?? "");
    return actual.toLowerCase() === path.resolve(server.dataDir).toLowerCase();
  } catch {
    return false;
  } finally {
    await client.end().catch(() => undefined);
  }
};

const pidFileOf = (dataDir: string): string => path.join(dataDir, "postmaster.pid");

/** The port a running (or crashed) server recorded in its postmaster.pid, or null. */
export const pidFilePort = (dataDir: string): number | null => {
  try {
    // postmaster.pid: pid, data dir, start time, port, ...
    const port = Number(fs.readFileSync(pidFileOf(dataDir), "utf8").split(/\r?\n/)[3]);
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
};

/**
 * Removes a `postmaster.pid` nothing is behind any more (postgres would normally cope with it itself, but a recycled
 * process id can make it refuse). Only call this once nothing of ours answers on its port; the data is recovered from
 * the WAL on start.
 */
export const removeStalePidFile = (dataDir: string): void => {
  fs.rmSync(pidFileOf(dataDir), { force: true });
};

export const isInitialised = (dataDir: string): boolean => fs.existsSync(path.join(dataDir, "PG_VERSION"));

/** Refuses a data directory another Postgres major created. `remedy` says what to do about it. */
export const assertDataDirMajor = (dataDir: string, remedy: string): void => {
  const versionFile = path.join(dataDir, "PG_VERSION");
  if (!fs.existsSync(versionFile)) return;
  const major = Number(fs.readFileSync(versionFile, "utf8").trim());
  if (major !== EXPECTED_PG_MAJOR) {
    throw new Error(`${dataDir} was created by Postgres ${major}, this project needs ${EXPECTED_PG_MAJOR}. ${remedy}`);
  }
};

/** The running server's `server_version` (e.g. "18.4"), after refusing any major but Neon's. */
export const assertServerMajor = async (server: LocalServer, purpose: string): Promise<string> => {
  const client = superuserClient(server);
  await client.connect();
  try {
    const { rows } = await client.query<{ num: string; version: string }>(
      "SELECT current_setting('server_version_num') AS num, current_setting('server_version') AS version",
    );
    const major = Math.floor(Number(rows[0]?.num) / 10_000);
    if (major !== EXPECTED_PG_MAJOR) {
      throw new Error(
        `The embedded Postgres is major ${major}, but ${purpose} needs ${EXPECTED_PG_MAJOR} (Neon's). ` +
          `Refusing to run: row-level security, triggers and error text differ between majors. ` +
          `Pin an embedded-postgres build for Postgres ${EXPECTED_PG_MAJOR}.`,
      );
    }
    return rows[0]?.version ?? String(major);
  } finally {
    await client.end();
  }
};

/** Creates `database` if it does not exist. Returns whether it had to. */
export const ensureDatabase = async (server: LocalServer, database: string): Promise<boolean> => {
  const client = superuserClient(server);
  await client.connect();
  try {
    const { rowCount } = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
    if (rowCount) return false;
    await client.query(`CREATE DATABASE ${client.escapeIdentifier(database)}`);
    return true;
  } finally {
    await client.end();
  }
};

/** `pg_ctl stop -m fast`, waiting for the server to be gone. */
export const pgCtlStop = async (dataDir: string): Promise<void> => {
  execFileSync(await pgCtlPath(), ["stop", "-D", dataDir, "-m", "fast", "-w", "-t", "60"], { stdio: "pipe" });
};

/**
 * Whether a postmaster is running on this data directory, by `pg_ctl status` — which reads the directory's own
 * `postmaster.pid` and checks that process is alive — so it answers without a password and whatever the port.
 */
export const pgCtlIsRunning = async (dataDir: string): Promise<boolean> => {
  if (!fs.existsSync(dataDir)) return false;
  // Resolved outside the try: a missing platform package is an error, not "not running".
  const pgCtl = await pgCtlPath();
  try {
    execFileSync(pgCtl, ["status", "-D", dataDir], { stdio: "pipe" });
    return true;
  } catch {
    // 3: not running; 4: no accessible data directory.
    return false;
  }
};

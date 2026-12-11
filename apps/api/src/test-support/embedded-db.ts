// Local Postgres for the integration suite (fix 02). Instead of the Neon test branch (about 80 ms per
// round trip, ~9 round trips per request) the runner starts a real Postgres on this machine, runs the
// same migrations, and stops it afterwards. The Neon branch stays available as `TEST_DB=neon`.
//
// Two halves:
//   - the constants and pure resolvers at the top, imported by every worker (`setup-env.ts`) — they must
//     not load `embedded-postgres`, so that package is only ever imported dynamically, in the main
//     process, from `startEmbeddedPostgres`;
//   - the lifecycle below, used by `global-setup.ts` only.
//
// Nothing here is a secret: the server listens on 127.0.0.1, holds only throwaway test data and the
// passwords below are used by nothing else.
//
// The helpers both local servers need (this one and the development database, fix 06) are in
// `dev-support/local-postgres.ts`; the two never share a data directory, a port or a database.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertDataDirMajor,
  assertServerMajor,
  canConnect,
  ensureDatabase,
  INITDB_FLAGS,
  isOurServer,
  type LocalServer,
  pgCtlStop,
  pidFilePort,
  removeStalePidFile,
} from "../dev-support/local-postgres.js";

export { EXPECTED_PG_MAJOR } from "../dev-support/local-postgres.js";

export const TEST_DB_MODES = ["embedded", "neon"] as const;
export type TestDbMode = (typeof TEST_DB_MODES)[number];

/** The one place `TEST_DB` is read. */
export const resolveTestDbMode = (env: Readonly<Record<string, string | undefined>>): TestDbMode => {
  const raw = env.TEST_DB?.trim();
  if (!raw) return "embedded";
  if ((TEST_DB_MODES as readonly string[]).includes(raw)) return raw as TestDbMode;
  throw new Error(`TEST_DB must be one of: ${TEST_DB_MODES.join(", ")} (got "${raw}").`);
};

export const EMBEDDED_HOST = "localhost";
export const EMBEDDED_DEFAULT_PORT = 54329;
export const EMBEDDED_DATABASE = "hrms_test";

// Fixed, throwaway, local-only. The superuser is the "owner" connection (like Neon's schema owner it
// bypasses row-level security); the two runtime roles are created by the migration and given these
// passwords by `provisionRoles()`, exactly as on Neon.
const OWNER_USER = "postgres";
const OWNER_PASSWORD = "hrms_local_test_owner";
const APP_PASSWORD = "hrms_local_test_app";
const PLATFORM_PASSWORD = "hrms_local_test_platform";

export const embeddedPort = (env: Readonly<Record<string, string | undefined>>): number => {
  const raw = env.TEST_DB_PORT?.trim();
  if (!raw) return EMBEDDED_DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error(`TEST_DB_PORT must be a port between 1024 and 65535 (got "${raw}").`);
  }
  return port;
};

const urlFor = (user: string, password: string, port: number): string =>
  `postgresql://${user}:${password}@${EMBEDDED_HOST}:${port}/${EMBEDDED_DATABASE}`;

export const embeddedUrls = (port: number) => ({
  DATABASE_URL_TEST: urlFor(OWNER_USER, OWNER_PASSWORD, port),
  DATABASE_URL_TEST_APP: urlFor("hrms_app", APP_PASSWORD, port),
  DATABASE_URL_TEST_PLATFORM: urlFor("hrms_platform", PLATFORM_PASSWORD, port),
  TEST_DB_ALLOWED_HOST: EMBEDDED_HOST,
});

/**
 * The environment `assertSafeTestDatabase` is run against. In `neon` mode it is the process environment
 * untouched. In `embedded` mode the four test variables come from this module (whatever `.env` holds for
 * them is ignored) and everything else — above all the dev `DATABASE_URL*` — is kept, so rule 2 still
 * compares the local host against the real dev database.
 */
export const resolveTestEnv = (
  env: Readonly<Record<string, string | undefined>>,
): { mode: TestDbMode; env: Readonly<Record<string, string | undefined>> } => {
  const mode = resolveTestDbMode(env);
  if (mode === "neon") return { mode, env };
  return { mode, env: { ...env, ...embeddedUrls(embeddedPort(env)) } };
};

// ---------------------------------------------------------------------------------------------------
// Lifecycle (main process only)
// ---------------------------------------------------------------------------------------------------

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const EMBEDDED_DATA_DIR = path.join(apiRoot, ".test-db");
export const embeddedDataDir = (env: Readonly<Record<string, string | undefined>>): string => {
  const requested = env.TEST_DB_DIR?.trim();
  if (!requested) return EMBEDDED_DATA_DIR;
  const resolved = path.resolve(requested);
  if (path.dirname(resolved) !== apiRoot || !path.basename(resolved).startsWith(".test-db")) {
    throw new Error(`TEST_DB_DIR must be a dedicated .test-db directory directly under ${apiRoot}.`);
  }
  return resolved;
};

// fsync off: this is disposable test data, and a killed server still recovers from its WAL (only an OS
// crash could corrupt the directory, and the fix for that is deleting it). timezone matches Neon's GMT.
const POSTGRES_FLAGS = [
  "-c", "listen_addresses=127.0.0.1",
  "-c", "fsync=off",
  "-c", "synchronous_commit=off",
  "-c", "full_page_writes=off",
  "-c", "timezone=GMT",
  "-c", "max_connections=200",
];

export type EmbeddedServer = { port: number; host: string; stop: () => Promise<void> };

const localServer = (dataDir: string, port: number): LocalServer => ({ dataDir, port, user: OWNER_USER, password: OWNER_PASSWORD });

const portBusyMessage = (port: number): string =>
  `Port ${port} is already in use by something that is not this test database. ` +
  `Free it, or set TEST_DB_PORT to another port (currently ${port}).`;

/**
 * Leaves the data directory and the port in a state `postgres` can start from: a server of ours left
 * behind by a killed run is shut down, a stale `postmaster.pid` is removed, anything else on the port is
 * an error that names the port and the variable.
 */
const recoverFromPreviousRun = async (port: number, dataDir: string): Promise<void> => {
  const recordedPort = pidFilePort(dataDir);
  for (const candidate of new Set([port, recordedPort].filter((value): value is number => value !== null))) {
    if (!(await canConnect(candidate))) continue;
    if (!(await isOurServer(localServer(dataDir, port), candidate))) throw new Error(portBusyMessage(candidate));
    // Ours, still running: a previous run was killed before it could stop it.
    console.log(`[integration] stopping the test Postgres left behind by a previous run (port ${candidate})`);
    await pgCtlStop(dataDir);
  }
  // A postmaster that no longer answers (hung, or left by a run that was killed) keeps its io_worker and backend children
  // alive. It is ended with its whole process tree, and only when its command line names this data directory.
  const leftover = pidFilePid(dataDir);
  if (leftover !== null && ownsDataDir(leftover, dataDir)) {
    console.log(`[integration] ending the test Postgres left behind by a previous run (pid ${leftover}) and its child processes`);
    endProcessTree(leftover);
  }
  // Nothing answers on its port, so any postmaster.pid left is stale.
  removeStalePidFile(dataDir);
  if (await canConnect(port)) throw new Error(portBusyMessage(port));
};

/** The postmaster pid a data directory recorded (line 1 of its postmaster.pid), or null. */
const pidFilePid = (dataDir: string): number | null => {
  try {
    const pid = Number(fs.readFileSync(path.join(dataDir, "postmaster.pid"), "utf8").split(/\r?\n/)[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
};

const normalisePath = (value: string): string => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/**
 * Whether a process command line names `dataDir` as a whole path and is a postgres process. Pure: the match ends at a quote,
 * whitespace or the end of the line, so `.test-db-verify-1` never matches `.test-db`, and `.dev-db` never matches either.
 */
export const commandLineNamesDataDir = (commandLine: string, dataDir: string): boolean => {
  const line = normalisePath(commandLine);
  const target = normalisePath(dataDir);
  if (!line.includes("postgres") || !target) return false;
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}(?=["'\\s]|$)`).test(line);
};

/**
 * Whether the live process `pid` is a postgres started on exactly `dataDir`: its command line names that directory as a
 * whole path (so `.test-db-verify-1` never matches `.test-db`, and the development database never matches). A pid that
 * no longer exists, or whose command line cannot be read, is not ours.
 */
const ownsDataDir = (pid: number, dataDir: string): boolean => {
  let commandLine = "";
  try {
    commandLine = process.platform === "win32"
      ? execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      : execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return false;
  }
  return commandLineNamesDataDir(commandLine, dataDir);
};

/**
 * Ends a postmaster together with its child processes (io_worker, checkpointer, backends…). On Windows `taskkill /t` walks
 * the process tree; children are reaped only while their parent is still alive, which is why this runs on the postmaster
 * before anything else.
 */
const endProcessTree = (pid: number): void => {
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(pid), "/t", "/f"], { stdio: "ignore" });
    else process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
};

/** Synchronous last resort for `process.on("exit")`: no async work is allowed there. */
const killByPidFileSync = (dataDir: string): void => {
  const pid = pidFilePid(dataDir);
  if (pid !== null && ownsDataDir(pid, dataDir)) endProcessTree(pid);
};

let started: EmbeddedServer | null = null;

/** Starts (initialising on first use) the local server. Idempotent within a process. Stop it with the returned `stop`. */
export const startEmbeddedPostgres = async (env: Readonly<Record<string, string | undefined>>): Promise<EmbeddedServer> => {
  if (started) return started;
  const port = embeddedPort(env);

  const databaseDir = embeddedDataDir(env);
  assertDataDirMajor(databaseDir, "It only holds disposable test data: use a fresh .test-db-* folder for a clean run.");
  await recoverFromPreviousRun(port, databaseDir);

  // Dynamic on purpose: workers import this file for the constants and must not load the package.
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  // Server chatter would drown the test output; the tail is kept so a failed start can say why.
  let logTail = "";
  const remember = (chunk: unknown): void => {
    logTail = (logTail + String(chunk)).slice(-2000);
  };
  const server = new EmbeddedPostgres({
    databaseDir,
    port,
    user: OWNER_USER,
    password: OWNER_PASSWORD,
    persistent: true,
    initdbFlags: INITDB_FLAGS,
    postgresFlags: POSTGRES_FLAGS,
    onLog: remember,
    onError: remember,
  });

  if (!fs.existsSync(path.join(databaseDir, "PG_VERSION"))) {
    console.log("[integration] first run: creating the local test database (one-off, a few seconds)");
    await server.initialise();
  }

  try {
    await server.start();
  } catch (err) {
    throw new Error(
      `The local test Postgres did not start on port ${port}${err instanceof Error ? `: ${err.message}` : "."}
${logTail}
` +
        `If ${databaseDir} is damaged, use a fresh .test-db-* folder for a clean run.`,
    );
  }

  let stopped = false;
  const onExit = (): void => killByPidFileSync(databaseDir);
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    started = null;
    process.off("exit", onExit);
    await server.stop();
    // A clean stop removes the lock file. If the postmaster is still alive after it (a failed stop), end its tree here,
    // so no io_worker outlives this run. The package ends the process by force on Windows, which leaves its lock file behind.
    const leftover = pidFilePid(databaseDir);
    if (leftover !== null && ownsDataDir(leftover, databaseDir)) endProcessTree(leftover);
    fs.rmSync(path.join(databaseDir, "postmaster.pid"), { force: true });
  };
  // If the runner dies without reaching teardown (uncaught exception, process.exit), this still reaps the
  // server. SIGINT/SIGTERM are handled by embedded-postgres's own exit hook, which calls stop().
  process.on("exit", onExit);

  try {
    await assertServerMajor(localServer(databaseDir, port), "the integration suite");
    await ensureDatabase(localServer(databaseDir, port), EMBEDDED_DATABASE);
  } catch (err) {
    await stop();
    throw err;
  }

  started = { port, host: EMBEDDED_HOST, stop };
  return started;
};

// `npm run db:local -- <start|stop|status|reset>` — the development database on this machine (fix 06).
//
// A Postgres 18 from the `embedded-postgres` platform package (the same build the integration suite runs on), with
// its own data directory (`apps/api/.dev-db/`), started by `pg_ctl` so it keeps running after this command returns
// and after `npm run dev` exits. Port, database and passwords come from the three DATABASE_URL* values in `.env`;
// `start` and `reset` refuse to run unless all three point at this machine (dev-db-config.ts).
//
// Never part of the production build (tsconfig.build.json excludes dev-support/).
import "../lib/load-env.js";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { provisionRoles } from "../lib/provision-roles.js";
import { assertNoPlaceholders, assertResettable, type DevDatabase, resolveDevDatabase } from "./dev-db-config.js";
import {
  assertDataDirMajor,
  assertServerMajor,
  canConnect,
  ensureDatabase,
  INITDB_FLAGS,
  isInitialised,
  type LocalServer,
  pgCtlIsRunning,
  pgCtlPath,
  pgCtlStop,
  pidFilePort,
  removeStalePidFile,
  superuserClient,
} from "./local-postgres.js";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const repoRoot = path.resolve(apiRoot, "../..");
const DEV_DATA_DIR = path.join(apiRoot, ".dev-db");
// Outside the data directory: crash recovery opens every file in it, and on Windows this one is held open by the
// running server, so recovery waited 30 s on a sharing violation.
const LOG_FILE = path.join(apiRoot, ".dev-db.log");
// Written once the database, migrations, roles and seed are all in place. Until then every `start` finishes the job,
// so a first start interrupted half-way is completed by the next one (each step is idempotent).
const SETUP_MARKER = path.join(DEV_DATA_DIR, "hrms-setup-complete");

// The test server's flags (test-support/embedded-db.ts) except durability: fsync, synchronous_commit and
// full_page_writes stay on, because this data is kept for weeks and a laptop crash must not corrupt it.
const postgresFlags = (port: number): string[] => [
  "-p", String(port),
  "-c", "listen_addresses=127.0.0.1",
  "-c", "timezone=GMT",
  "-c", "max_connections=200",
];

const say = (message: string): void => console.log(`[db:local] ${message}`);

const serverOf = (db: DevDatabase): LocalServer => ({ dataDir: DEV_DATA_DIR, port: db.port, user: db.ownerUser, password: db.ownerPassword });

const RESET_HINT = "Run `npm run db:local -- reset` to rebuild it (this deletes the development data).";

const logTail = (): string => {
  try {
    return fs.readFileSync(LOG_FILE, "utf8").slice(-2000);
  } catch {
    return "";
  }
};

/** Can the superuser from DATABASE_URL_OWNER log in? `false` for a wrong user or password; other errors are thrown. */
const canLogIn = async (server: LocalServer, port = server.port): Promise<boolean> => {
  const client = superuserClient(server, port);
  try {
    await client.connect();
    return true;
  } catch (err) {
    // 28P01 invalid_password, 28000 invalid_authorization_specification (no such role).
    if ((err as { code?: string }).code === "28P01" || (err as { code?: string }).code === "28000") return false;
    throw err;
  } finally {
    await client.end().catch(() => undefined);
  }
};

const passwordMismatchMessage = (user: string): string =>
  `Cannot log in to the development database as "${user}" with the user and password in DATABASE_URL_OWNER. ` +
  `Both were fixed when .dev-db was first created, so changing them in .env afterwards has no effect. ${RESET_HINT}`;

const initialise = async (server: LocalServer): Promise<void> => {
  // Dynamic on purpose: nothing else in the repo may load the package (it is a devDependency).
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  let output = "";
  const remember = (chunk: unknown): void => {
    output = (output + String(chunk)).slice(-2000);
  };
  const pgServer = new EmbeddedPostgres({
    databaseDir: server.dataDir,
    port: server.port,
    user: server.user,
    password: server.password,
    persistent: true,
    initdbFlags: INITDB_FLAGS,
    onLog: remember,
    onError: remember,
  });
  try {
    await pgServer.initialise();
  } catch (err) {
    throw new Error(`Could not create ${server.dataDir}${err instanceof Error ? `: ${err.message}` : "."}\n${output}`);
  }
};

const pgCtlStart = async (server: LocalServer): Promise<void> => {
  // Two Windows traps (fixes 07, 08). The postmaster inherits pg_ctl's console: on the terminal's console, closing that
  // terminal makes every new backend die at start-up (0xC0000142) and the server loops on "reinitializing", and a
  // Ctrl+C there shuts it down. windowsHide with no inherited file handle gives pg_ctl a hidden console of its own
  // (CREATE_NO_WINDOW; `detached` would open a visible one). It also inherits pg_ctl's stdout/stderr and keeps them
  // open, so wait for pg_ctl to exit, not for its output to end, then let go of the pipes.
  const child = spawn(
    await pgCtlPath(),
    ["start", "-D", server.dataDir, "-l", LOG_FILE, "-w", "-t", "60", "-o", postgresFlags(server.port).join(" ")],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  let output = "";
  const collect = (chunk: Buffer): void => {
    output += chunk.toString();
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", resolve);
  }).finally(() => {
    child.stdout.destroy();
    child.stderr.destroy();
  });
  if (exitCode !== 0) {
    throw new Error(`The development Postgres did not start on port ${server.port}.\n${output}${logTail()}\nThe full log is ${LOG_FILE}.`);
  }
};

const runPrisma = (args: string[], what: string): void => {
  // Through node directly, like the integration runner: spawning npx/.cmd shims needs a shell on Windows. The config
  // (prisma7.config.ts) reads DATABASE_URL_OWNER, already checked to be this machine.
  try {
    execFileSync(process.execPath, [path.join(repoRoot, "node_modules/prisma/build/index.js"), ...args, "--config", "prisma7.config.ts"], {
      cwd: repoRoot,
      stdio: "inherit",
    });
  } catch {
    throw new Error(`${what} failed (output above). Fix the cause and run \`npm run db:local -- start\` again: it picks up where it stopped.`);
  }
};

const completeSetup = async (db: DevDatabase): Promise<void> => {
  if (fs.existsSync(SETUP_MARKER)) return;
  const server = serverOf(db);
  if (await ensureDatabase(server, db.database)) say(`created database ${db.database}`);
  say("applying migrations (prisma migrate deploy)");
  runPrisma(["migrate", "deploy"], "prisma migrate deploy");
  // The migration creates hrms_app / hrms_platform without passwords; set them from DATABASE_URL / _PLATFORM.
  await provisionRoles({ ownerUrl: db.ownerUrl, appUrl: db.appUrl, platformUrl: db.platformUrl });
  say("set the hrms_app and hrms_platform passwords");
  say("seeding (prisma db seed)");
  runPrisma(["db", "seed"], "prisma db seed");
  fs.writeFileSync(SETUP_MARKER, `${new Date().toISOString()}\n`);
};

const start = async (): Promise<void> => {
  // Before any file or connection: refuses placeholders and anything that is not this machine.
  assertNoPlaceholders(process.env);
  const db = resolveDevDatabase(process.env);
  const server = serverOf(db);
  assertDataDirMajor(DEV_DATA_DIR, RESET_HINT);

  if (await pgCtlIsRunning(DEV_DATA_DIR)) {
    const port = pidFilePort(DEV_DATA_DIR);
    if (port !== db.port) {
      throw new Error(
        `The development Postgres is already running on port ${port ?? "unknown"}, but DATABASE_URL_OWNER names port ${db.port}. ` +
          "Run `npm run db:local -- stop`, then start it again.",
      );
    }
    if (!(await canConnect(port))) {
      throw new Error(`pg_ctl reports a server on ${DEV_DATA_DIR}, but nothing answers on port ${port}. Try again in a few seconds.`);
    }
    if (!(await canLogIn(server))) throw new Error(passwordMismatchMessage(db.ownerUser));
    await completeSetup(db);
    say(`already running on 127.0.0.1:${port}`);
    return;
  }

  // Nothing of ours is running, so a postmaster.pid left behind (a kill -9, a crash) is stale.
  removeStalePidFile(DEV_DATA_DIR);
  if (await canConnect(db.port)) {
    throw new Error(
      `Port ${db.port} (from DATABASE_URL_OWNER) is already in use by something that is not the development database. ` +
        "Free it, or move all three DATABASE_URL* values to another port.",
    );
  }

  if (!isInitialised(DEV_DATA_DIR)) {
    say(`first start: creating ${DEV_DATA_DIR} (one-off; then migrate, roles and seed)`);
    await initialise(server);
  }
  await pgCtlStart(server);

  let version: string;
  try {
    if (!(await canLogIn(server))) throw new Error(passwordMismatchMessage(db.ownerUser));
    version = await assertServerMajor(server, "the development database");
  } catch (err) {
    await pgCtlStop(DEV_DATA_DIR);
    throw err;
  }
  await completeSetup(db);
  say(`running on 127.0.0.1:${db.port} (Postgres ${version}); it keeps running until \`npm run db:local -- stop\``);
};

const stop = async (): Promise<void> => {
  if (!(await pgCtlIsRunning(DEV_DATA_DIR))) {
    say("not running");
    return;
  }
  await pgCtlStop(DEV_DATA_DIR);
  say("stopped");
};

const status = async (): Promise<void> => {
  if (!isInitialised(DEV_DATA_DIR)) {
    say(`not created yet (${DEV_DATA_DIR}); \`npm run db:local -- start\` creates it`);
    return;
  }
  const major = fs.readFileSync(path.join(DEV_DATA_DIR, "PG_VERSION"), "utf8").trim();
  const running = await pgCtlIsRunning(DEV_DATA_DIR);
  const port = running ? pidFilePort(DEV_DATA_DIR) : null;
  say(running ? `running on 127.0.0.1:${port ?? "?"}` : "stopped");
  say(`data directory: ${DEV_DATA_DIR}`);
  if (!fs.existsSync(SETUP_MARKER)) say("setup (migrate, roles, seed) has not finished; `start` completes it");
  if (!running || port === null) {
    say(`Postgres ${major}`);
    return;
  }
  // Only ever connects to this machine, and only with the .env credentials if they are for this machine too.
  let db: DevDatabase;
  try {
    db = resolveDevDatabase(process.env);
  } catch (err) {
    say(`Postgres ${major}; not connecting: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  const server = { ...serverOf(db), port };
  if (!(await canLogIn(server))) {
    say(`Postgres ${major}`);
    say(passwordMismatchMessage(db.ownerUser));
    return;
  }
  say(`Postgres ${await assertServerMajor(server, "the development database")}`);
  if (port !== db.port) say(`note: DATABASE_URL_OWNER names port ${db.port}; restart (stop, start) to move it`);
};

const confirm = async (question: string): Promise<boolean> => {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
};

const reset = async (args: string[]): Promise<void> => {
  // Refused before the question is even asked.
  assertResettable(process.env);
  if (!args.includes("--yes")) {
    const yes = await confirm(`[db:local] This deletes ${DEV_DATA_DIR} and every row in the development database. Continue? [y/N] `);
    if (!yes) {
      say("reset cancelled (pass --yes to skip the question)");
      process.exitCode = 1;
      return;
    }
  }
  if (await pgCtlIsRunning(DEV_DATA_DIR)) await pgCtlStop(DEV_DATA_DIR);
  fs.rmSync(DEV_DATA_DIR, { recursive: true, force: true });
  say(`deleted ${DEV_DATA_DIR}`);
  await start();
};

const USAGE = "Usage: npm run db:local -- <start|stop|status|reset> [--yes]";

const main = async (): Promise<void> => {
  const [action, ...rest] = process.argv.slice(2);
  switch (action) {
    case "start":
      return start();
    case "stop":
      return stop();
    case "status":
      return status();
    case "reset":
      return reset(rest);
    default:
      console.error(USAGE);
      process.exitCode = 1;
  }
};

main().catch((err: unknown) => {
  console.error(`[db:local] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});

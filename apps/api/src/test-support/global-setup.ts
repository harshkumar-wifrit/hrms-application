// Once per run, in the main process, as the test database's owner (raw SQL, so the append-only rule
// that later specs put on PunchLog for the *app* role does not apply to cleanup).
import "../lib/load-env.js";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { provisionRoles } from "../lib/provision-roles.js";
import { type EmbeddedServer, embeddedDataDir, resolveTestEnv, startEmbeddedPostgres } from "./embedded-db.js";
import { acquireRunLock } from "./run-lock.js";
import { assertSafeTestDatabase } from "./safety.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

// Same four rows as prisma/seed.ts — tests rely on them but never create them.
const MODULES = [
  ["core_hr", "Core HR", "Employees, departments, designations"],
  ["attendance", "Attendance", "Device punches, attendance register"],
  ["ess", "Employee Self-Service", "Leave requests, employee profile"],
  ["reports", "Reports", "Cross-module reporting and exports"],
] as const;

// Never truncated: the migration history and the reference rows.
const KEEP = new Set(["_prisma_migrations", "Module"]);

const migrateDeploy = (testUrl: string): void => {
  // Run the prisma CLI through node directly: spawning npx/.cmd shims needs a shell on Windows. The
  // config reads DATABASE_URL_OWNER, so it is set for the child only — this process's env is untouched.
  // The advisory lock is skipped because the URL is Neon's pooler: a session-level lock taken through
  // pgbouncer can outlive the process that took it and then time every later run out (Prisma's
  // documented workaround). This runner is the only thing that migrates the test branch.
  try {
    execFileSync(
      process.execPath,
      [path.join(repoRoot, "node_modules/prisma/build/index.js"), "migrate", "deploy", "--config", "prisma7.config.ts"],
      {
        cwd: repoRoot,
        env: { ...process.env, DATABASE_URL_OWNER: testUrl, PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK: "1" },
        encoding: "utf8",
        stdio: "pipe",
      },
    );
  } catch (err) {
    const output = err as { stdout?: string; stderr?: string };
    throw new Error(`prisma migrate deploy failed against the test database:
${output.stdout ?? ""}${output.stderr ?? ""}`);
  }
};

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

const truncateAll = async (client: pg.Client): Promise<void> => {
  const { rows } = await client.query<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
  );
  const tables = rows.map((row) => row.tablename).filter((name) => !KEEP.has(name));
  if (tables.length > 0) {
    await client.query(`TRUNCATE TABLE ${tables.map(quote).join(", ")} CASCADE`);
  }
};

// Email jobs are born parked in the test database (runAt 2100). Every test file's worker claims whatever is due,
// and several files raise notifications as a side effect (a role change is NT-06) — without this, jobs.int.test.ts
// would find other files' email jobs ahead of its own in the queue. A test that wants an email job to run
// un-parks it (notifications.int.test.ts does, for its one end-to-end run through the real queue). Digest send jobs
// (spec 45) are parked too: notifications-v2.int.test.ts drives `deliverDigest` itself with a capturing provider. Import commit jobs
// (spec 41) are parked the same way: a test runs its own batch's job with `runJobNow` (test-support/jobs.ts), so another
// file's worker never commits it at a moment the test does not control. Test database only:
// `assertSafeTestDatabase` has already refused anything else, and the teardown below removes it again.
const parkEmailJobs = async (client: pg.Client): Promise<void> => {
  await client.query(`CREATE OR REPLACE FUNCTION itest_park_email_jobs() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN NEW."runAt" := TIMESTAMP '2100-01-01 00:00:00'; RETURN NEW; END $$`);
  await client.query('DROP TRIGGER IF EXISTS itest_park_email_jobs ON "Job"');
  await client.query(`CREATE TRIGGER itest_park_email_jobs BEFORE INSERT ON "Job" FOR EACH ROW
    WHEN (NEW."type" IN ('notification.email', 'notification.digest-email', 'core-hr.import.commit', 'core-hr.import.validate')) EXECUTE FUNCTION itest_park_email_jobs()`);
};

const unparkEmailJobs = async (client: pg.Client): Promise<void> => {
  await client.query('DROP TRIGGER IF EXISTS itest_park_email_jobs ON "Job"');
  await client.query("DROP FUNCTION IF EXISTS itest_park_email_jobs()");
};

const withClient = async (testUrl: string, fn: (client: pg.Client) => Promise<void>): Promise<void> => {
  const client = new pg.Client({ connectionString: testUrl });
  await client.connect();
  try {
    await fn(client);
  } finally {
    await client.end();
  }
};

/**
 * embedded-postgres registers `async-exit-hook`, whose `beforeExit` handler calls `process.exit(0)` explicitly. That
 * overrode the `process.exitCode = 1` vitest sets when a test fails, so a failing integration run exited 0 and CI
 * would have passed it (found at the Spec 42 gate). Runs in vitest's main process: an explicit exit(0) keeps a
 * failure code that is already set; every other exit is unchanged.
 */
const keepFailureExitCode = (): void => {
  const realExit = process.exit.bind(process);
  process.exit = ((code?: number | string | null) => {
    const failed = process.exitCode !== undefined && process.exitCode !== 0 && process.exitCode !== "0";
    return realExit((code === 0 || code === "0") && failed ? process.exitCode : code);
  }) as typeof process.exit;
};

export default async function setup(): Promise<() => Promise<void>> {
  keepFailureExitCode();
  // TEST_DB picks the server: a Postgres this runner starts on this machine (default) or the Neon test
  // branch. Everything after this point is identical in both modes.
  const { mode, env } = resolveTestEnv(process.env);
  // Before anything touches the server: a second run against the same database would stop this one's server or
  // truncate its data. Keyed by the data directory (embedded) or the host and database (Neon).
  const lockKey =
    mode === "embedded"
      ? `embedded|${path.resolve(embeddedDataDir(process.env)).toLowerCase()}`
      : `neon|${(() => {
          const url = new URL(env.DATABASE_URL_TEST ?? "postgresql://unset");
          return `${url.host}${url.pathname}`;
        })()}`;
  const runLock = acquireRunLock(lockKey);
  let server: EmbeddedServer | null = null;
  try {
    if (mode === "embedded") server = await startEmbeddedPostgres(process.env);
  } catch (err) {
    runLock.release();
    throw err;
  }

  try {
    // Throws before any connection is made if a rule fails, which makes vitest exit non-zero.
    const { testUrl, appUrl, platformUrl, host } = assertSafeTestDatabase(env);
    // Runner output, not application logging: shows which database the run is about to use.
    console.log(`[integration] test database: ${mode}, host: ${host}`);

    migrateDeploy(testUrl);
    // The migration creates hrms_app / hrms_platform without passwords; set them from the test URLs.
    await provisionRoles({ ownerUrl: testUrl, appUrl, platformUrl });

    await withClient(testUrl, async (client) => {
      for (const [code, name, description] of MODULES) {
        await client.query(
          `INSERT INTO "Module" (code, name, description) VALUES ($1::"ModuleCode", $2, $3)
           ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description`,
          [code, name, description],
        );
      }
      await truncateAll(client);
      await parkEmailJobs(client);
    });

    // Files remove their own tenants; this is the backstop that leaves only the Module rows behind.
    return async () => {
      try {
        await withClient(testUrl, async (client) => {
          await unparkEmailJobs(client);
          await truncateAll(client);
        });
      } finally {
        await server?.stop();
        runLock.release();
      }
    };
  } catch (err) {
    // A failed setup never reaches teardown, so the server this run started is stopped here.
    await server?.stop();
    runLock.release();
    throw err;
  }
}

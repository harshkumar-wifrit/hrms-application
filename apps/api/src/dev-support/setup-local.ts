// `npm run setup:local` — the whole local onboarding after `npm ci` (developer setup). It does three things and reuses
// the rest:
//   1. Environment files: creates `.env` from `.env.example` and `apps/web/.env` from its template, generating every
//      secret with `crypto.randomBytes`. Existing values are never overwritten (local-env.ts holds the rules).
//   2. Database: `npm run db:local -- start` — the existing embedded Postgres, roles, migrations, RLS and seed (fix 06).
//      Then `npm run db:migrate:deploy`, so migrations added by a `git pull` are applied on every run.
//   3. Application: `npm run dev` (web, API, worker), once the web app and the API answer.
// Run again at any time: it changes nothing that already exists, and never resets the database.
//
// `--no-start` does steps 1 and 2 only. Nothing here prints a password, secret or key; only variable names and URLs.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { activeValue, apiPortOf, cryptoRandom, planRootEnv, planWebEnv, SetupError } from "./local-env.js";
import { canConnect, isInitialised } from "./local-postgres.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const apiRoot = path.resolve(here, "../..");
const repoRoot = path.resolve(apiRoot, "../..");
const DEV_DATA_DIR = path.join(apiRoot, ".dev-db");
// The web app's port: PORT when set (Next reads it too, so `PORT=3100 npm run setup:local` moves both), else 3000.
const WEB_PORT = Number(process.env.PORT) || 3000;
const REQUIRED_NODE_MAJOR = 24;
const READY_TIMEOUT_MS = 240_000;

const say = (message: string): void => console.log(`[setup:local] ${message}`);

const readOptional = (file: string): string | null => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);

const readRequired = (file: string): string => {
  const text = readOptional(file);
  if (text === null) throw new SetupError(`${path.relative(repoRoot, file)} is missing from the repository. Get a current copy from git (git pull), then run setup again.`);
  return text;
};

const checkNode = (): void => {
  const major = Number(process.versions.node.split(".")[0]);
  if (major !== REQUIRED_NODE_MAJOR) {
    throw new SetupError(
      `Node.js ${REQUIRED_NODE_MAJOR} is required (the version in .nvmrc); this is ${process.version}. ` +
        "Install it (`nvm install 24 && nvm use 24`, or fnm), open a new terminal, and run `npm run setup:local` again.",
    );
  }
};

/** Runs a fixed npm script with the terminal's output. The commands are constants, never built from input. */
const runScript = (command: string): number => {
  const result = spawnSync(command, { cwd: repoRoot, stdio: "inherit", shell: true });
  return result.status ?? 1;
};

const assertPortsFree = async (ports: number[]): Promise<void> => {
  const busy: number[] = [];
  for (const port of ports) if (await canConnect(port)) busy.push(port);
  if (busy.length === 0) return;
  throw new SetupError(
    `Port ${busy.join(" and ")} is already in use on this machine (${WEB_PORT} is the web app, the API port is API_PORT in .env). ` +
      "If `npm run dev` is still running from earlier, stop it with Ctrl+C and run `npm run setup:local` again. " +
      `Otherwise find what holds the port (Windows: \`netstat -ano | findstr :${WEB_PORT}\`) and stop it, or change API_PORT in .env. Nothing was changed.`,
  );
};

const waitForAnswer = async (url: string, timeoutMs: number): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { redirect: "manual" });
      if (response.status < 500) return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return false;
};

const describeDatabase = (ownerUrl: string | undefined): string => {
  if (!ownerUrl) return "not configured";
  try {
    const url = new URL(ownerUrl);
    return `${url.hostname}:${url.port || "5432"}, database ${decodeURIComponent(url.pathname.replace(/^\//, ""))}`;
  } catch {
    return "configured";
  }
};

const summary = (rootText: string, apiPort: string, started: boolean): string => {
  const adminEmail = activeValue(rootText, "SEED_PLATFORM_ADMIN_EMAIL") ?? "(SEED_PLATFORM_ADMIN_EMAIL in .env)";
  const lines = [
    started ? "HRMS is running." : "Setup complete. Nothing is running yet.",
    "",
    `  Web app         http://localhost:${WEB_PORT}`,
    `  API             http://localhost:${apiPort}   (health: /health)`,
    `  Worker          ${started ? "running with npm run dev" : "starts with npm run dev"}`,
    `  Database        ${describeDatabase(activeValue(rootText, "DATABASE_URL_OWNER"))} (embedded Postgres, data in apps/api/.dev-db)`,
    "",
    `  Platform admin  ${adminEmail}`,
    "                  password: SEED_PLATFORM_ADMIN_PASSWORD in .env (generated for you; not printed here)",
    "  Demo company    Acme Textiles (local only): owner@acmetextiles.in, priya@acmetextiles.in",
    "                  demo password: see README, \"Signing in\"",
    "",
    "  Stop: Ctrl+C here. Stop the database too: npm run db:local -- stop",
  ];
  return lines.join("\n");
};

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  const noStart = args.includes("--no-start");
  const unknown = args.filter((arg) => arg !== "--no-start");
  if (unknown.length > 0) throw new SetupError(`Unknown option: ${unknown.join(" ")}. Usage: npm run setup:local [-- --no-start]`);

  checkNode();

  const rootPath = path.join(repoRoot, ".env");
  const webPath = path.join(repoRoot, "apps/web/.env");
  const rootPlan = planRootEnv({
    template: readRequired(path.join(repoRoot, ".env.example")),
    existing: readOptional(rootPath),
    dbInitialised: isInitialised(DEV_DATA_DIR),
    random: cryptoRandom,
  });
  const apiPort = apiPortOf(rootPlan.text);
  const webPlan = planWebEnv({
    template: readRequired(path.join(repoRoot, "apps/web/.env.example")),
    existing: readOptional(webPath),
    apiPort,
  });

  await assertPortsFree([WEB_PORT, Number(apiPort)]);

  if (rootPlan.action !== "unchanged") fs.writeFileSync(rootPath, rootPlan.text);
  if (webPlan.action !== "unchanged") fs.writeFileSync(webPath, webPlan.text);
  const describeAction = (action: string, filled: string[]): string =>
    action === "unchanged" ? "kept (already complete)" : action === "created" ? "created" : `updated (${filled.join(", ") || "web API URL"})`;
  say(`.env: ${describeAction(rootPlan.action, rootPlan.filled)}`);
  say(`apps/web/.env: ${webPlan.action === "unchanged" ? "kept (already complete)" : webPlan.action}`);

  say("starting the local database (first start: create, migrate, set role passwords, seed)");
  if (runScript("npm run db:local -- start") !== 0) {
    throw new SetupError("The database step failed (output above). Fix that cause, then run `npm run setup:local` again: each step picks up where it stopped.");
  }
  say("applying migrations not yet in the database");
  if (runScript("npm run db:migrate:deploy") !== 0) {
    throw new SetupError("Applying migrations failed (output above). Fix the cause and run `npm run setup:local` again.");
  }

  if (noStart) {
    console.log(`\n${summary(rootPlan.text, apiPort, false)}\n`);
    return;
  }

  say("starting the web app, API and worker (npm run dev)");
  const dev: ChildProcess = spawn("npm run dev", { cwd: repoRoot, stdio: "inherit", shell: true });
  dev.on("exit", (code) => {
    process.exitCode = code ?? 1;
  });
  void (async () => {
    const [api, web] = await Promise.all([
      waitForAnswer(`http://127.0.0.1:${apiPort}/health`, READY_TIMEOUT_MS),
      waitForAnswer(`http://localhost:${WEB_PORT}/`, READY_TIMEOUT_MS),
    ]);
    if (api && web) console.log(`\n${summary(rootPlan.text, apiPort, true)}\n`);
    else say(`the web app or the API did not answer within ${READY_TIMEOUT_MS / 60_000} minutes; read the output above for the cause.`);
  })();
};

main().catch((err: unknown) => {
  console.error(`[setup:local] ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});

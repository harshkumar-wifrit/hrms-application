// Where the local development database is (fix 06), read from `.env` and nowhere else. Pure — `env` is passed in —
// so every refusal is unit-tested without a database. `db:local start` and `reset` call this before they touch a
// file or open a connection: it is what keeps the script from initialising, migrating or seeding Neon by mistake.
//
// A refusal names the variable and, at most, its host; never a password or a whole URL.

export const DEV_DB_VARIABLES = ["DATABASE_URL_OWNER", "DATABASE_URL", "DATABASE_URL_PLATFORM"] as const;
type DevDbVariable = (typeof DEV_DB_VARIABLES)[number];

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);
const DEFAULT_PORT = 5432;

export type DevDatabase = {
  port: number;
  database: string;
  /** The superuser `initdb` creates; the "owner" connection that migrates (bypasses RLS, like Neon's owner). */
  ownerUser: string;
  ownerPassword: string;
  ownerUrl: string;
  appUrl: string;
  platformUrl: string;
};

export class UnsafeDevDatabaseError extends Error {
  constructor(message: string) {
    super(`Refusing to touch the development database: ${message}`);
    this.name = "UnsafeDevDatabaseError";
  }
}

const LOCAL_HINT = "The development database runs on this machine (see .env.example for the local values).";

type Parsed = { name: DevDbVariable; url: URL; port: number; database: string };

const parse = (env: Readonly<Record<string, string | undefined>>, name: DevDbVariable): Parsed => {
  const value = env[name]?.trim();
  if (!value) throw new UnsafeDevDatabaseError(`${name} is not set. ${LOCAL_HINT}`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UnsafeDevDatabaseError(`${name} is not a valid connection URL.`);
  }
  const host = url.hostname.toLowerCase();
  if (!LOCAL_HOSTS.has(host)) {
    throw new UnsafeDevDatabaseError(`${name} points at ${host || "no host"}, not 127.0.0.1 or localhost. ${LOCAL_HINT}`);
  }
  const port = url.port ? Number(url.port) : DEFAULT_PORT;
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!database) throw new UnsafeDevDatabaseError(`${name} names no database.`);
  return { name, url, port, database };
};

export const resolveDevDatabase = (env: Readonly<Record<string, string | undefined>>): DevDatabase => {
  const [owner, app, platform] = DEV_DB_VARIABLES.map((name) => parse(env, name)) as [Parsed, Parsed, Parsed];
  for (const other of [app, platform]) {
    if (other.port !== owner.port) {
      throw new UnsafeDevDatabaseError(`${other.name} is on port ${other.port}, DATABASE_URL_OWNER on ${owner.port}. All three must be the same server.`);
    }
    if (other.database !== owner.database) {
      throw new UnsafeDevDatabaseError(`${other.name} names a different database from DATABASE_URL_OWNER. All three must be the same database.`);
    }
  }
  const ownerUser = decodeURIComponent(owner.url.username);
  const ownerPassword = decodeURIComponent(owner.url.password);
  if (!ownerUser || !ownerPassword) {
    throw new UnsafeDevDatabaseError("DATABASE_URL_OWNER needs a user and a password: they become the local superuser.");
  }
  return {
    port: owner.port,
    database: owner.database,
    ownerUser,
    ownerPassword,
    ownerUrl: owner.url.href,
    appUrl: app.url.href,
    platformUrl: platform.url.href,
  };
};

/** Secrets and passwords that `.env.example` ships as `CHANGE_ME_…` placeholders and that must be replaced before any start. */
export const PLACEHOLDER_CHECKED_VARIABLES = [
  "DATABASE_URL_OWNER",
  "DATABASE_URL",
  "DATABASE_URL_PLATFORM",
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
  "FIELD_ENCRYPTION_KEYS",
  "FIELD_HASH_KEY",
  "SEED_PLATFORM_ADMIN_PASSWORD",
] as const;

/**
 * Refuses before any file or connection when one of those variables still holds a placeholder. Names the variables, never
 * their values. `db:local start` and `reset` call this first, and `npm run dev` runs `start`, so the whole dev flow stops here.
 */
export const assertNoPlaceholders = (env: Readonly<Record<string, string | undefined>>): void => {
  const unresolved = PLACEHOLDER_CHECKED_VARIABLES.filter((name) => env[name]?.includes("CHANGE_ME"));
  if (unresolved.length > 0) {
    throw new UnsafeDevDatabaseError(
      `these .env values still contain a CHANGE_ME placeholder: ${unresolved.join(", ")}. ` +
        "Replace each one with your own value (README, \"Generate your secrets\"), then start again. Nothing was started or changed.",
    );
  }
};

/** `reset` deletes the data directory; never where NODE_ENV says production, and never with placeholders still in .env. */
export const assertResettable = (env: Readonly<Record<string, string | undefined>>): DevDatabase => {
  if (env.NODE_ENV === "production") throw new UnsafeDevDatabaseError("NODE_ENV is production.");
  assertNoPlaceholders(env);
  return resolveDevDatabase(env);
};

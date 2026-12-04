// The integration runner writes to a real database (it truncates tables), so it must be impossible to
// point it at dev or production by accident. Everything here is pure — `env` is passed in — so each
// failing rule is unit-tested without a database. Passwords are never read into a message: only the
// host (and, for rule 2, the port) of a URL is ever reported.
//
// Since spec 23 the suite uses three connections to the one test database, mirroring production:
//   DATABASE_URL_TEST           the schema owner  — migrations, truncation, the factories (bypasses RLS)
//   DATABASE_URL_TEST_APP       as `hrms_app`      — what the app under test uses for tenant requests
//   DATABASE_URL_TEST_PLATFORM  as `hrms_platform` — what the app under test uses for platform paths

export type TestDatabaseEnv = Readonly<Record<string, string | undefined>>;

export type SafeTestDatabase = { testUrl: string; appUrl: string; platformUrl: string; host: string };

export class UnsafeTestDatabaseError extends Error {
  constructor(
    readonly rule: 1 | 2 | 3 | 4 | 5,
    message: string,
  ) {
    super(`Refusing to run the integration tests — rule ${rule}: ${message}`);
    this.name = "UnsafeTestDatabaseError";
  }
}

const hostOf = (value: string | undefined): string | null => {
  if (!value) return null;
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "" ? null : host;
  } catch {
    return null;
  }
};

// Every name for this machine is one host: the dev database on 127.0.0.1 and the test one on localhost are on
// the same machine, and only the port can keep them apart.
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const DEFAULT_PORT = "5432";

/** Normalised `host:port` of a connection URL (fix 06), or null. Never includes credentials or the database. */
const endpointOf = (value: string | undefined): string | null => {
  const host = hostOf(value);
  if (!host) return null;
  const port = new URL(value as string).port || DEFAULT_PORT;
  return `${LOOPBACK.has(host) ? "localhost" : host}:${port}`;
};

// The test variables are checked against each other (rules 1 and 5), not against the dev database.
const isTestVariable = (name: string): boolean => name.startsWith("DATABASE_URL_TEST");

export const assertSafeTestDatabase = (env: TestDatabaseEnv): SafeTestDatabase => {
  // Rule 1: all three test URLs exist and are URLs.
  const testUrl = env.DATABASE_URL_TEST;
  if (!testUrl) {
    throw new UnsafeTestDatabaseError(1, "DATABASE_URL_TEST is not set. Point it at the dedicated Neon test branch.");
  }
  const testHost = hostOf(testUrl);
  if (!testHost) {
    throw new UnsafeTestDatabaseError(1, "DATABASE_URL_TEST is not a valid connection URL.");
  }
  const appUrl = env.DATABASE_URL_TEST_APP;
  const platformUrl = env.DATABASE_URL_TEST_PLATFORM;
  for (const [name, value] of [
    ["DATABASE_URL_TEST_APP", appUrl],
    ["DATABASE_URL_TEST_PLATFORM", platformUrl],
  ] as const) {
    if (!value) {
      throw new UnsafeTestDatabaseError(1, `${name} is not set. It is the test branch's connection as the runtime role.`);
    }
    if (!hostOf(value)) {
      throw new UnsafeTestDatabaseError(1, `${name} is not a valid connection URL.`);
    }
  }

  // Rule 2: it is not the endpoint (host and port) of DATABASE_URL, nor of any other non-test DATABASE_URL*
  // variable. A different database name on the same server does not help: the runner truncates and owns the
  // whole server. `localhost`, 127.0.0.1 and ::1 are the same host (fix 06).
  const testEndpoint = endpointOf(testUrl);
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith("DATABASE_URL") || isTestVariable(name)) continue;
    if (endpointOf(value) === testEndpoint) {
      throw new UnsafeTestDatabaseError(
        2,
        `DATABASE_URL_TEST is on the same endpoint (${testEndpoint}) as ${name}. The test database must be a separate server.`,
      );
    }
  }

  // Rule 3: an explicit, typed opt-in naming exactly that host.
  const allowedHost = env.TEST_DB_ALLOWED_HOST?.trim().toLowerCase();
  if (!allowedHost) {
    throw new UnsafeTestDatabaseError(
      3,
      `TEST_DB_ALLOWED_HOST is not set. Set it to ${testHost} to confirm that is the test database.`,
    );
  }
  if (allowedHost !== testHost) {
    throw new UnsafeTestDatabaseError(
      3,
      `TEST_DB_ALLOWED_HOST (${allowedHost}) does not match the host of DATABASE_URL_TEST (${testHost}).`,
    );
  }

  // Rule 4: never in production.
  if (env.NODE_ENV === "production") {
    throw new UnsafeTestDatabaseError(4, "NODE_ENV is production.");
  }

  // Rule 5: the runtime-role URLs point at the same host as the test database. The app under test is
  // given these as DATABASE_URL / DATABASE_URL_PLATFORM, so a wrong host here would aim it elsewhere.
  for (const [name, value] of [
    ["DATABASE_URL_TEST_APP", appUrl],
    ["DATABASE_URL_TEST_PLATFORM", platformUrl],
  ] as const) {
    if (hostOf(value) !== testHost) {
      throw new UnsafeTestDatabaseError(
        5,
        `${name} does not have the same host as DATABASE_URL_TEST (${testHost}). All three must name the test branch.`,
      );
    }
  }

  return { testUrl, appUrl: appUrl as string, platformUrl: platformUrl as string, host: testHost };
};

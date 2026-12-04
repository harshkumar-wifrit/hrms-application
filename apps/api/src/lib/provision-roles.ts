// Sets the login passwords of the two runtime roles (spec 23). The migration creates `hrms_app` and
// `hrms_platform` without passwords so nothing secret is committed; the password of each is whatever is
// already in its connection URL (DATABASE_URL / DATABASE_URL_PLATFORM), applied through the schema
// owner's connection. Idempotent — run it after every `prisma migrate deploy` that created the roles.
import pg from "pg";

export type ProvisionRolesInput = { ownerUrl: string; appUrl: string; platformUrl: string };

const EXPECTED_USERS = { app: "hrms_app", platform: "hrms_platform" } as const;

const passwordFor = (label: string, url: string, expectedUser: string): string => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${label} is not a valid connection URL.`);
  }
  if (decodeURIComponent(parsed.username) !== expectedUser) {
    throw new Error(`${label} must connect as the role "${expectedUser}".`);
  }
  const password = decodeURIComponent(parsed.password);
  if (!password) throw new Error(`${label} has no password.`);
  return password;
};

export const provisionRoles = async ({ ownerUrl, appUrl, platformUrl }: ProvisionRolesInput): Promise<void> => {
  // Checked before any connection is made, so a wrong URL never reaches the database.
  const passwords: [string, string][] = [
    [EXPECTED_USERS.app, passwordFor("DATABASE_URL", appUrl, EXPECTED_USERS.app)],
    [EXPECTED_USERS.platform, passwordFor("DATABASE_URL_PLATFORM", platformUrl, EXPECTED_USERS.platform)],
  ];

  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    for (const [role, password] of passwords) {
      // ALTER ROLE cannot take bind parameters, so the statement is built server-side with %I / %L
      // quoting — the password is never concatenated into SQL here.
      const { rows } = await client.query<{ sql: string }>(
        "SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', $1::text, $2::text) AS sql",
        [role, password],
      );
      await client.query(rows[0]!.sql);
    }
  } finally {
    await client.end();
  }
};

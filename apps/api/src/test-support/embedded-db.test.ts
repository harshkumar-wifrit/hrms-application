import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  EMBEDDED_DEFAULT_PORT,
  embeddedPort,
  commandLineNamesDataDir,
  embeddedDataDir,
  embeddedUrls,
  resolveTestDbMode,
  resolveTestEnv,
} from "./embedded-db.js";
import { assertSafeTestDatabase, UnsafeTestDatabaseError } from "./safety.js";

const DEV_HOST = "ep-dev-456-pooler.example.neon.tech";
const NEON_TEST_HOST = "ep-test-123-pooler.example.neon.tech";

// A realistic developer .env: dev on a Neon host, and (optionally) the Neon test branch for `test:integration:neon`.
const devEnv = {
  DATABASE_URL: `postgresql://hrms_app:dev-secret@${DEV_HOST}/neondb?sslmode=require`,
  DATABASE_URL_PLATFORM: `postgresql://hrms_platform:dev-secret@${DEV_HOST}/neondb?sslmode=require`,
  DATABASE_URL_OWNER: `postgresql://dev_owner:dev-secret@${DEV_HOST}/neondb?sslmode=require`,
  NODE_ENV: "test",
};
const neonTestVars = {
  DATABASE_URL_TEST: `postgresql://test_owner:test-secret@${NEON_TEST_HOST}/neondb`,
  DATABASE_URL_TEST_APP: `postgresql://hrms_app:test-secret@${NEON_TEST_HOST}/neondb`,
  DATABASE_URL_TEST_PLATFORM: `postgresql://hrms_platform:test-secret@${NEON_TEST_HOST}/neondb`,
  TEST_DB_ALLOWED_HOST: NEON_TEST_HOST,
};

const ruleOf = (env: Record<string, string | undefined>): number | undefined => {
  try {
    assertSafeTestDatabase(env);
  } catch (err) {
    if (err instanceof UnsafeTestDatabaseError) return err.rule;
    throw err;
  }
  return undefined;
};

describe("fix 02 TEST_DB mode", () => {
  it("defaults to embedded, and accepts both named modes", () => {
    expect(resolveTestDbMode({})).toBe("embedded");
    expect(resolveTestDbMode({ TEST_DB: "" })).toBe("embedded");
    expect(resolveTestDbMode({ TEST_DB: "embedded" })).toBe("embedded");
    expect(resolveTestDbMode({ TEST_DB: "neon" })).toBe("neon");
  });

  it("rejects an unknown value with a message naming the allowed ones", () => {
    expect(() => resolveTestDbMode({ TEST_DB: "sqlite" })).toThrow(/embedded, neon/);
    expect(() => resolveTestDbMode({ TEST_DB: "sqlite" })).toThrow(/sqlite/);
  });
});

describe("fix 02 embedded port", () => {
  it("is 54329 unless TEST_DB_PORT says otherwise", () => {
    expect(embeddedPort({})).toBe(EMBEDDED_DEFAULT_PORT);
    expect(EMBEDDED_DEFAULT_PORT).toBe(54329);
    expect(embeddedPort({ TEST_DB_PORT: "55000" })).toBe(55000);
  });

  it("rejects a value that is not a usable port, naming the variable", () => {
    for (const bad of ["abc", "80", "70000", "5.5"]) {
      expect(() => embeddedPort({ TEST_DB_PORT: bad })).toThrow(/TEST_DB_PORT/);
    }
  });
});

describe("isolated embedded data directory", () => {
  it("allows a dedicated .test-db directory only under apps/api", () => {
    const apiRoot = process.cwd();
    expect(embeddedDataDir({})).toBe(path.join(apiRoot, ".test-db"));
    const dedicated = path.join(apiRoot, ".test-db-spec41-fresh");
    expect(embeddedDataDir({ TEST_DB_DIR: dedicated })).toBe(dedicated);
    expect(() => embeddedDataDir({ TEST_DB_DIR: path.join(apiRoot, ".dev-db") })).toThrow(/dedicated .test-db directory/);
    expect(() => embeddedDataDir({ TEST_DB_DIR: path.join(apiRoot, "..", "outside") })).toThrow(/dedicated .test-db directory/);
  });
});

describe("fix 02 embedded URLs and the safety rules", () => {
  it("pass all five rules against a realistic .env, with no DATABASE_URL_TEST* set at all", () => {
    const { mode, env } = resolveTestEnv(devEnv);
    expect(mode).toBe("embedded");
    const safe = assertSafeTestDatabase(env);
    expect(safe.host).toBe("localhost");
    expect(new URL(safe.testUrl).hostname).toBe("localhost");
    expect(new URL(safe.appUrl).username).toBe("hrms_app");
    expect(new URL(safe.platformUrl).username).toBe("hrms_platform");
  });

  it("ignore whatever .env holds for the test variables (the Neon branch is not used in embedded mode)", () => {
    const { env } = resolveTestEnv({ ...devEnv, ...neonTestVars });
    expect(assertSafeTestDatabase(env).host).toBe("localhost");
  });

  it("follow TEST_DB_PORT", () => {
    const { env } = resolveTestEnv({ ...devEnv, TEST_DB_PORT: "55111" });
    expect(new URL(assertSafeTestDatabase(env).testUrl).port).toBe("55111");
  });

  it("rule 2: are refused when any non-test DATABASE_URL* is on the test server's endpoint", () => {
    const local = `postgresql://u:p@localhost:${EMBEDDED_DEFAULT_PORT}/hrms`;
    for (const name of ["DATABASE_URL", "DATABASE_URL_PLATFORM", "DATABASE_URL_OWNER", "DATABASE_URL_UNPOOLED"]) {
      const { env } = resolveTestEnv({ ...devEnv, [name]: local });
      expect(ruleOf(env)).toBe(2);
    }
  });

  it("rule 2 also follows TEST_DB_PORT", () => {
    const { env } = resolveTestEnv({ ...devEnv, TEST_DB_PORT: "55111", DATABASE_URL: "postgresql://u:p@127.0.0.1:55111/hrms_dev" });
    expect(ruleOf(env)).toBe(2);
  });
});

// Fix 06: the dev database is a local server too (127.0.0.1:54328), so rule 2 compares endpoints, not hostnames.
describe("fix 06 rule 2 with a local dev database", () => {
  const localDev = (host: string, port: number) => ({
    DATABASE_URL: `postgresql://hrms_app:dev-secret@${host}:${port}/hrms_dev`,
    DATABASE_URL_PLATFORM: `postgresql://hrms_platform:dev-secret@${host}:${port}/hrms_dev`,
    DATABASE_URL_OWNER: `postgresql://postgres:dev-secret@${host}:${port}/hrms_dev`,
    NODE_ENV: "test",
  });

  it("lets the embedded test URLs pass when dev is 127.0.0.1:54328", () => {
    const { env } = resolveTestEnv(localDev("127.0.0.1", 54328));
    expect(assertSafeTestDatabase(env).host).toBe("localhost");
  });

  it("lets the embedded test URLs pass when dev is localhost:54328", () => {
    const { env } = resolveTestEnv(localDev("localhost", 54328));
    expect(assertSafeTestDatabase(env).host).toBe("localhost");
  });

  it("refuses, naming rule 2, when a non-test DATABASE_URL* is on the test port under any name for this machine", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]", "LOCALHOST"]) {
      for (const name of ["DATABASE_URL", "DATABASE_URL_PLATFORM", "DATABASE_URL_OWNER"]) {
        const { env } = resolveTestEnv({ ...localDev("127.0.0.1", 54328), [name]: `postgresql://u:p@${host}:54329/hrms_dev` });
        expect(ruleOf(env), `${name} on ${host}:54329`).toBe(2);
        expect(() => assertSafeTestDatabase(env)).toThrow(/rule 2: .*localhost:54329/);
      }
    }
  });

  it("refuses the same endpoint even under a different database name", () => {
    const { env } = resolveTestEnv({ ...localDev("127.0.0.1", 54328), DATABASE_URL_OWNER: "postgresql://u:p@127.0.0.1:54329/postgres" });
    expect(ruleOf(env)).toBe(2);
  });

  it("never puts a password in the refusal message", () => {
    const { env } = resolveTestEnv({ ...localDev("127.0.0.1", 54328), DATABASE_URL: "postgresql://u:dev-secret@127.0.0.1:54329/hrms_dev" });
    expect(() => assertSafeTestDatabase(env)).toThrow(/rule 2/);
    expect(() => assertSafeTestDatabase(env)).not.toThrow(/dev-secret/);
  });

  it("rule 4: are refused in production", () => {
    const { env } = resolveTestEnv({ ...devEnv, NODE_ENV: "production" });
    expect(ruleOf(env)).toBe(4);
  });

  it("never put a password in the refusal message", () => {
    const { env } = resolveTestEnv({ ...devEnv, DATABASE_URL: `postgresql://u:dev-secret@localhost:${EMBEDDED_DEFAULT_PORT}/hrms` });
    let message = "";
    try {
      assertSafeTestDatabase(env);
    } catch (err) {
      message = (err as Error).message;
    }
    const urls = embeddedUrls(EMBEDDED_DEFAULT_PORT);
    expect(message).not.toBe("");
    expect(message).not.toContain("dev-secret");
    for (const url of [urls.DATABASE_URL_TEST, urls.DATABASE_URL_TEST_APP, urls.DATABASE_URL_TEST_PLATFORM]) {
      expect(message).not.toContain(new URL(url).password);
    }
  });
});

describe("fix 02 neon mode", () => {
  it("leaves the environment exactly as it is, so the Neon rules and variables behave as before", () => {
    const input = { ...devEnv, ...neonTestVars, TEST_DB: "neon" };
    const { mode, env } = resolveTestEnv(input);
    expect(mode).toBe("neon");
    expect(env).toBe(input);
    expect(assertSafeTestDatabase(env).host).toBe(NEON_TEST_HOST);
  });

  it("still requires the Neon test variables (rule 1)", () => {
    const { env } = resolveTestEnv({ ...devEnv, TEST_DB: "neon" });
    expect(ruleOf(env)).toBe(1);
  });
});

// Process cleanup must end only the postgres that belongs to this test data directory (never the development database,
// never a sibling test directory, never another developer's cluster).
describe("commandLineNamesDataDir", () => {
  const testDir = "C:\\Users\\dev\\hrms\\apps\\api\\.test-db";
  const postmaster = (dir: string) => `"C:/hrms/node_modules/@embedded-postgres/windows-x64/native/bin/postgres.exe"  -D "${dir}" -p 54329`;

  it("matches the postmaster of exactly this data directory, whatever the slash style", () => {
    expect(commandLineNamesDataDir(postmaster("C:/Users/dev/hrms/apps/api/.test-db"), testDir)).toBe(true);
    expect(commandLineNamesDataDir(`postgres.exe -D C:\\Users\\dev\\hrms\\apps\\api\\.test-db -p 54329`, testDir)).toBe(true);
  });

  it("does not match a sibling test directory that begins with the same name", () => {
    expect(commandLineNamesDataDir(postmaster("C:/Users/dev/hrms/apps/api/.test-db-verify-1211"), testDir)).toBe(false);
  });

  it("does not match the development database or a process that is not postgres", () => {
    expect(commandLineNamesDataDir(postmaster("C:/Users/dev/hrms/apps/api/.dev-db"), testDir)).toBe(false);
    expect(commandLineNamesDataDir("node ../../scripts/vitest.mjs run .test-db", testDir)).toBe(false);
  });

  it("the io_worker children carry no data directory, so they are reached through their postmaster's tree, not by name", () => {
    expect(commandLineNamesDataDir('postgres.exe --forkchild="io_worker" 6752', testDir)).toBe(false);
  });
});

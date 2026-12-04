import { describe, expect, it } from "vitest";
import { assertSafeTestDatabase, UnsafeTestDatabaseError } from "./safety.js";

const TEST_HOST = "ep-test-123-pooler.example.neon.tech";
const DEV_HOST = "ep-dev-456-pooler.example.neon.tech";

const good = {
  DATABASE_URL: `postgresql://hrms_app:dev-secret@${DEV_HOST}/neondb?sslmode=require`,
  DATABASE_URL_PLATFORM: `postgresql://hrms_platform:dev-secret@${DEV_HOST}/neondb?sslmode=require`,
  DATABASE_URL_OWNER: `postgresql://dev_owner:dev-secret@${DEV_HOST}/neondb?sslmode=require`,
  DATABASE_URL_TEST: `postgresql://test_owner:test-secret@${TEST_HOST}/neondb?sslmode=require`,
  DATABASE_URL_TEST_APP: `postgresql://hrms_app:test-secret@${TEST_HOST}/neondb?sslmode=require`,
  DATABASE_URL_TEST_PLATFORM: `postgresql://hrms_platform:test-secret@${TEST_HOST}/neondb?sslmode=require`,
  TEST_DB_ALLOWED_HOST: TEST_HOST,
  NODE_ENV: "test",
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

describe("AC-01 assertSafeTestDatabase", () => {
  it("accepts a separate, allow-listed test host and returns the three test URLs", () => {
    expect(assertSafeTestDatabase(good)).toEqual({
      testUrl: good.DATABASE_URL_TEST,
      appUrl: good.DATABASE_URL_TEST_APP,
      platformUrl: good.DATABASE_URL_TEST_PLATFORM,
      host: TEST_HOST,
    });
  });

  it("rule 1: refuses when DATABASE_URL_TEST is unset or empty", () => {
    expect(ruleOf({ ...good, DATABASE_URL_TEST: undefined })).toBe(1);
    expect(ruleOf({ ...good, DATABASE_URL_TEST: "" })).toBe(1);
  });

  it("rule 1: refuses when DATABASE_URL_TEST is not a URL", () => {
    expect(ruleOf({ ...good, DATABASE_URL_TEST: "not a url" })).toBe(1);
  });

  it("rule 1: refuses when a runtime-role test URL is unset or not a URL", () => {
    expect(ruleOf({ ...good, DATABASE_URL_TEST_APP: undefined })).toBe(1);
    expect(ruleOf({ ...good, DATABASE_URL_TEST_PLATFORM: "" })).toBe(1);
    expect(ruleOf({ ...good, DATABASE_URL_TEST_APP: "not a url" })).toBe(1);
  });

  it("rule 2: refuses when the test URL is the dev URL", () => {
    expect(ruleOf({ ...good, DATABASE_URL_TEST: good.DATABASE_URL, TEST_DB_ALLOWED_HOST: DEV_HOST })).toBe(2);
  });

  it("rule 2: compares endpoints, so a different user, database or query string does not help", () => {
    const sameHost = `postgresql://other:pw@${DEV_HOST}/another_db`;
    expect(ruleOf({ ...good, DATABASE_URL_TEST: sameHost, TEST_DB_ALLOWED_HOST: DEV_HOST })).toBe(2);
  });

  it("rule 2: an explicit :5432 is the same endpoint as no port", () => {
    const explicit = `postgresql://other:pw@${DEV_HOST}:5432/neondb`;
    expect(ruleOf({ ...good, DATABASE_URL_TEST: explicit, TEST_DB_ALLOWED_HOST: DEV_HOST })).toBe(2);
  });

  it("rule 2: also checks every other DATABASE_URL* variable, including the runtime roles", () => {
    expect(ruleOf({ ...good, DATABASE_URL_PROD: `postgresql://u:p@${TEST_HOST}/neondb` })).toBe(2);
    expect(ruleOf({ ...good, DATABASE_URL_UNPOOLED: `postgresql://u:p@${TEST_HOST.toUpperCase()}/neondb` })).toBe(2);
    expect(ruleOf({ ...good, DATABASE_URL_PLATFORM: `postgresql://u:p@${TEST_HOST}/neondb` })).toBe(2);
    expect(ruleOf({ ...good, DATABASE_URL_OWNER: `postgresql://u:p@${TEST_HOST}/neondb` })).toBe(2);
  });

  it("rule 3: refuses when TEST_DB_ALLOWED_HOST is missing", () => {
    expect(ruleOf({ ...good, TEST_DB_ALLOWED_HOST: undefined })).toBe(3);
    expect(ruleOf({ ...good, TEST_DB_ALLOWED_HOST: "  " })).toBe(3);
  });

  it("rule 3: refuses when TEST_DB_ALLOWED_HOST names a different host", () => {
    expect(ruleOf({ ...good, TEST_DB_ALLOWED_HOST: "ep-someone-else.example.neon.tech" })).toBe(3);
  });

  it("rule 4: refuses in production even when everything else is right", () => {
    expect(ruleOf({ ...good, NODE_ENV: "production" })).toBe(4);
  });

  it("rule 5: refuses when a runtime-role test URL names a different host than DATABASE_URL_TEST", () => {
    // The dev host: the app under test would be aimed at the dev database.
    const toDev = (user: string) => `postgresql://${user}:x@${DEV_HOST}/neondb`;
    expect(ruleOf({ ...good, DATABASE_URL_TEST_APP: toDev("hrms_app") })).toBe(5);
    expect(ruleOf({ ...good, DATABASE_URL_TEST_PLATFORM: toDev("hrms_platform") })).toBe(5);
    // Some third host is just as wrong.
    expect(ruleOf({ ...good, DATABASE_URL_TEST_APP: "postgresql://hrms_app:x@ep-elsewhere.example.neon.tech/neondb" })).toBe(5);
  });

  it("never puts a password in the message", () => {
    const cases = [
      { ...good, DATABASE_URL_TEST: good.DATABASE_URL, TEST_DB_ALLOWED_HOST: DEV_HOST },
      { ...good, TEST_DB_ALLOWED_HOST: "ep-someone-else.example.neon.tech" },
      { ...good, DATABASE_URL_TEST: "postgresql://u:test-secret@" },
      { ...good, DATABASE_URL_TEST_APP: `postgresql://hrms_app:test-secret@${DEV_HOST}/neondb` },
    ];
    for (const env of cases) {
      let message = "";
      try {
        assertSafeTestDatabase(env);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).not.toBe("");
      expect(message).not.toContain("test-secret");
      expect(message).not.toContain("dev-secret");
    }
  });
});

import { describe, expect, it } from "vitest";
import { assertNoPlaceholders, assertResettable, DEV_DB_VARIABLES, PLACEHOLDER_CHECKED_VARIABLES, resolveDevDatabase, UnsafeDevDatabaseError } from "./dev-db-config.js";

// The .env.example values.
const local = {
  DATABASE_URL: "postgresql://hrms_app:synthetic-test-app-password@127.0.0.1:54328/hrms_dev",
  DATABASE_URL_PLATFORM: "postgresql://hrms_platform:synthetic-test-platform-password@127.0.0.1:54328/hrms_dev",
  DATABASE_URL_OWNER: "postgresql://postgres:synthetic-test-owner-password@127.0.0.1:54328/hrms_dev",
};
const NEON = "ep-dev-456-pooler.c-4.ap-southeast-1.aws.neon.tech";
const neonUrl = (user: string) => `postgresql://${user}:neon-secret@${NEON}/neondb?sslmode=require`;

const messageOf = (env: Record<string, string | undefined>): string => {
  try {
    resolveDevDatabase(env);
  } catch (err) {
    expect(err).toBeInstanceOf(UnsafeDevDatabaseError);
    return (err as Error).message;
  }
  return "";
};

describe("fix 06 resolveDevDatabase", () => {
  it("accepts the .env.example values and takes port, database and the superuser from them", () => {
    expect(resolveDevDatabase(local)).toEqual({
      port: 54328,
      database: "hrms_dev",
      ownerUser: "postgres",
      ownerPassword: "synthetic-test-owner-password",
      ownerUrl: local.DATABASE_URL_OWNER,
      appUrl: local.DATABASE_URL,
      platformUrl: local.DATABASE_URL_PLATFORM,
    });
  });

  it("accepts localhost as well as 127.0.0.1, mixed between the three", () => {
    const mixed = { ...local, DATABASE_URL: local.DATABASE_URL.replace("127.0.0.1", "localhost") };
    expect(resolveDevDatabase(mixed).port).toBe(54328);
  });

  it("follows whatever port and database .env names", () => {
    const moved = Object.fromEntries(Object.entries(local).map(([k, v]) => [k, v.replace("54328", "55001").replace("hrms_dev", "mine")]));
    expect(resolveDevDatabase(moved)).toMatchObject({ port: 55001, database: "mine" });
  });

  it("refuses, naming the variable, when any of the three is on a Neon host", () => {
    for (const name of DEV_DB_VARIABLES) {
      const message = messageOf({ ...local, [name]: neonUrl("someone") });
      expect(message).toContain(name);
      expect(message).toContain(NEON);
      expect(message).not.toContain("neon-secret");
    }
  });

  it("refuses a developer .env that is still all on Neon, naming DATABASE_URL_OWNER first", () => {
    const message = messageOf({ DATABASE_URL: neonUrl("hrms_app"), DATABASE_URL_PLATFORM: neonUrl("hrms_platform"), DATABASE_URL_OWNER: neonUrl("owner") });
    expect(message).toMatch(/DATABASE_URL_OWNER points at/);
  });

  it("refuses a missing, empty or malformed variable, naming it", () => {
    for (const name of DEV_DB_VARIABLES) {
      expect(messageOf({ ...local, [name]: undefined })).toContain(`${name} is not set`);
      expect(messageOf({ ...local, [name]: "  " })).toContain(`${name} is not set`);
      expect(messageOf({ ...local, [name]: "not a url" })).toContain(`${name} is not a valid`);
    }
  });

  it("refuses three URLs that are not the same server or the same database", () => {
    expect(messageOf({ ...local, DATABASE_URL: local.DATABASE_URL.replace("54328", "54329") })).toMatch(/DATABASE_URL is on port 54329/);
    expect(messageOf({ ...local, DATABASE_URL_PLATFORM: local.DATABASE_URL_PLATFORM.replace("hrms_dev", "other") })).toMatch(
      /DATABASE_URL_PLATFORM names a different database/,
    );
    // No port means 5432, which is not 54328.
    expect(messageOf({ ...local, DATABASE_URL: "postgresql://hrms_app:x@127.0.0.1/hrms_dev" })).toMatch(/port 5432/);
  });

  it("refuses an owner without a user or password, and a URL without a database", () => {
    expect(messageOf({ ...local, DATABASE_URL_OWNER: "postgresql://postgres@127.0.0.1:54328/hrms_dev" })).toMatch(/user and a password/);
    expect(messageOf({ ...local, DATABASE_URL_OWNER: "postgresql://postgres:pw@127.0.0.1:54328" })).toMatch(/names no database/);
  });

  it("never puts a local password in a message", () => {
    const message = messageOf({ ...local, DATABASE_URL: local.DATABASE_URL.replace("54328", "1") });
    expect(message).not.toBe("");
    for (const secret of ["synthetic-test-app-password", "synthetic-test-platform-password", "synthetic-test-owner-password"]) {
      expect(message).not.toContain(secret);
    }
  });
});

describe("onboarding placeholder guard", () => {
  const real = {
    ...local,
    JWT_ACCESS_SECRET: "real-access-secret",
    JWT_REFRESH_SECRET: "real-refresh-secret",
    FIELD_ENCRYPTION_KEYS: "v1:realbase64",
    FIELD_HASH_KEY: "real-hash-key",
    SEED_PLATFORM_ADMIN_PASSWORD: "real-admin-password",
  };

  it("accepts real values", () => {
    expect(() => assertNoPlaceholders(real)).not.toThrow();
  });

  it("refuses a placeholder in each checked variable, naming it and never printing a value", () => {
    for (const name of PLACEHOLDER_CHECKED_VARIABLES) {
      let message = "";
      try {
        assertNoPlaceholders({ ...real, [name]: "CHANGE_ME_something" });
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain(name);
      expect(message).not.toContain("CHANGE_ME_something");
    }
  });

  it("names every placeholder at once", () => {
    expect(() => assertNoPlaceholders({ ...real, JWT_ACCESS_SECRET: "CHANGE_ME_a", FIELD_HASH_KEY: "v1:CHANGE_ME_b" })).toThrow(
      /JWT_ACCESS_SECRET, FIELD_HASH_KEY/,
    );
  });

  it("is applied before reset deletes anything", () => {
    expect(() => assertResettable({ ...real, DATABASE_URL: local.DATABASE_URL.replace("synthetic-test-app-password", "CHANGE_ME_local_app") })).toThrow(
      /CHANGE_ME placeholder: DATABASE_URL/,
    );
  });
});

describe("fix 06 assertResettable", () => {
  it("refuses in production even with local URLs", () => {
    expect(() => assertResettable({ ...local, NODE_ENV: "production" })).toThrow(/NODE_ENV is production/);
  });

  it("applies the same host rules as start", () => {
    expect(() => assertResettable({ ...local, DATABASE_URL_OWNER: neonUrl("owner") })).toThrow(/DATABASE_URL_OWNER points at/);
    expect(assertResettable({ ...local, NODE_ENV: "development" }).database).toBe("hrms_dev");
  });
});

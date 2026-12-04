// API_DOCS (spec 43): who can open the API description. env.ts parses process.env when it loads, so the
// schema is exercised directly with explicit objects after one import under a valid environment.
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://app:app@localhost:5432/unit";
  process.env.DATABASE_URL_PLATFORM ??= "postgresql://platform:platform@localhost:5432/unit";
  process.env.JWT_ACCESS_SECRET ??= "unit-test-access-secret";
  process.env.JWT_REFRESH_SECRET ??= "unit-test-refresh-secret";
  process.env.WEB_ORIGIN ??= "http://localhost:3000";
  process.env.FIELD_ENCRYPTION_KEYS ??= `v1:${Buffer.alloc(32, 1).toString("base64")}`;
  process.env.FIELD_HASH_KEY ??= Buffer.alloc(32, 2).toString("base64");
  delete process.env.API_DOCS;
});

import { envSchema } from "./env.js";

const base = {
  DATABASE_URL: "postgresql://app:app@localhost:5432/x",
  DATABASE_URL_PLATFORM: "postgresql://platform:platform@localhost:5432/x",
  JWT_ACCESS_SECRET: "a",
  JWT_REFRESH_SECRET: "b",
  WEB_ORIGIN: "http://localhost:3000",
  FIELD_ENCRYPTION_KEYS: "v1:key",
  FIELD_HASH_KEY: "key",
  // Production defaults to real email (spec 30), which needs a transport.
  SMTP_URL: "smtp://user:pass@mail.example.com:587",
  // Production needs the second-factor challenge secret (spec 32).
  MFA_CHALLENGE_SECRET: "m".repeat(32),
};

describe("API_DOCS", () => {
  it.each([
    ["development", "open"],
    ["test", "open"],
    ["production", "off"],
  ] as const)("defaults to %s → %s", (NODE_ENV, expected) => {
    const result = envSchema.safeParse({ ...base, NODE_ENV });
    expect(result.success && result.data.API_DOCS).toBe(expected);
  });

  it("defaults to open when NODE_ENV is not set (it is development then)", () => {
    const result = envSchema.safeParse(base);
    expect(result.success && result.data.API_DOCS).toBe("open");
  });

  it.each(["off", "admin"] as const)("accepts %s in production", (API_DOCS) => {
    const result = envSchema.safeParse({ ...base, NODE_ENV: "production", API_DOCS });
    expect(result.success && result.data.API_DOCS).toBe(API_DOCS);
  });

  it("refuses open in production with a message that says what to use instead", () => {
    const result = envSchema.safeParse({ ...base, NODE_ENV: "production", API_DOCS: "open" });
    expect(result.success).toBe(false);
    const issue = !result.success && result.error.issues[0];
    expect(issue && issue.path).toEqual(["API_DOCS"]);
    expect(issue && issue.message).toMatch(/API_DOCS=open is not allowed when NODE_ENV=production.*"admin" or "off"/);
  });

  it("rejects a value that is not one of the three", () => {
    expect(envSchema.safeParse({ ...base, API_DOCS: "public" }).success).toBe(false);
  });
});

describe("EMAIL_PROVIDER (spec 30)", () => {
  it.each([
    ["development", "log"],
    ["test", "log"],
    ["production", "smtp"],
  ] as const)("defaults to %s → %s", (NODE_ENV, expected) => {
    const result = envSchema.safeParse({ ...base, NODE_ENV });
    expect(result.success && result.data.EMAIL_PROVIDER).toBe(expected);
  });

  it("refuses smtp without SMTP_URL, naming the variable and the way out", () => {
    const result = envSchema.safeParse({ ...base, SMTP_URL: undefined, NODE_ENV: "production" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(["SMTP_URL"]);
      expect(result.error.issues[0]?.message).toContain("EMAIL_PROVIDER=log");
    }
  });

  it("accepts log without SMTP_URL, even in production", () => {
    const result = envSchema.safeParse({ ...base, SMTP_URL: undefined, NODE_ENV: "production", EMAIL_PROVIDER: "log" });
    expect(result.success).toBe(true);
  });

  it("has a default From address", () => {
    const result = envSchema.safeParse(base);
    expect(result.success && result.data.EMAIL_FROM).toMatch(/no-reply/);
  });
});

describe("MFA settings (spec 32)", () => {
  it("enforces by default and needs no challenge secret outside production", () => {
    const result = envSchema.safeParse({ ...base, MFA_CHALLENGE_SECRET: undefined, NODE_ENV: "development" });
    expect(result.success && result.data.MFA_ENFORCEMENT).toBe("on");
  });

  it("requires a challenge secret in production", () => {
    const result = envSchema.safeParse({ ...base, MFA_CHALLENGE_SECRET: undefined, NODE_ENV: "production" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(["MFA_CHALLENGE_SECRET"]);
  });

  it("refuses a challenge secret that is too short", () => {
    expect(envSchema.safeParse({ ...base, MFA_CHALLENGE_SECRET: "short" }).success).toBe(false);
  });

  it("refuses MFA_ENFORCEMENT=off in production but allows it elsewhere", () => {
    const production = envSchema.safeParse({ ...base, NODE_ENV: "production", MFA_ENFORCEMENT: "off" });
    expect(production.success).toBe(false);
    if (!production.success) expect(production.error.issues[0]?.path).toEqual(["MFA_ENFORCEMENT"]);
    expect(envSchema.safeParse({ ...base, NODE_ENV: "development", MFA_ENFORCEMENT: "off" }).success).toBe(true);
  });
});

describe("document storage (spec 36)", () => {
  it.each([
    ["development", "local"],
    ["test", "local"],
    ["production", "s3"],
  ] as const)("defaults STORAGE_PROVIDER to the right store in %s", (NODE_ENV, expected) => {
    const result = envSchema.safeParse({ ...base, NODE_ENV });
    expect(result.success && result.data.STORAGE_PROVIDER).toBe(expected);
  });

  it("refuses the local disk in production", () => {
    const result = envSchema.safeParse({ ...base, NODE_ENV: "production", STORAGE_PROVIDER: "local" });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(["STORAGE_PROVIDER"]);
  });

  it("points the local links at this API unless told otherwise", () => {
    const result = envSchema.safeParse({ ...base, API_PORT: "4100" });
    expect(result.success && result.data.API_PUBLIC_URL).toBe("http://localhost:4100");
    const custom = envSchema.safeParse({ ...base, API_PUBLIC_URL: "https://api.example.com/" });
    expect(custom.success && custom.data.API_PUBLIC_URL).toBe("https://api.example.com");
  });
});

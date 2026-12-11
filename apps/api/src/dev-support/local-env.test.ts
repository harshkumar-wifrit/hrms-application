import { describe, expect, it } from "vitest";
import { assertNoPlaceholders, PLACEHOLDER_CHECKED_VARIABLES, resolveDevDatabase } from "./dev-db-config.js";
import {
  activeValue,
  apiPortOf,
  cryptoRandom,
  GENERATED_KEYS,
  planRootEnv,
  planWebEnv,
  type RandomSource,
  SetupError,
  withPassword,
} from "./local-env.js";

// The shape of .env.example that matters here: placeholders, the local URLs, and a commented optional line.
const TEMPLATE = `# header comment
DATABASE_URL=postgresql://hrms_app:CHANGE_ME_local_app@127.0.0.1:54328/hrms_dev
DATABASE_URL_PLATFORM=postgresql://hrms_platform:CHANGE_ME_local_platform@127.0.0.1:54328/hrms_dev
DATABASE_URL_OWNER=postgresql://postgres:CHANGE_ME_local_owner@127.0.0.1:54328/hrms_dev
# EMAIL_PROVIDER=log
JWT_ACCESS_SECRET=CHANGE_ME_jwt_access_secret
JWT_REFRESH_SECRET=CHANGE_ME_jwt_refresh_secret
FIELD_ENCRYPTION_KEYS=CHANGE_ME_v1_key
FIELD_HASH_KEY=CHANGE_ME_base64_32_bytes
WEB_ORIGIN=http://localhost:3000
API_PORT=4000
SEED_PLATFORM_ADMIN_EMAIL=admin@example.com
SEED_PLATFORM_ADMIN_PASSWORD=CHANGE_ME_platform_admin_password
`;

const WEB_TEMPLATE = `# web
NEXT_PUBLIC_API_URL=http://localhost:4000
`;

let counter = 0;
// Distinct, deterministic bytes per call: enough to tell generated values apart in the tests.
const counting: RandomSource = { bytes: (count) => Buffer.alloc(count, ++counter) };
const real: RandomSource = cryptoRandom;

const parsed = (text: string): Record<string, string | undefined> =>
  Object.fromEntries(
    [...PLACEHOLDER_CHECKED_VARIABLES, "JWT_ACCESS_SECRET", "STORAGE_SIGNING_SECRET", "SEED_PLATFORM_ADMIN_PASSWORD"].map((key) => [
      key,
      activeValue(text, key),
    ]),
  );

const created = () => planRootEnv({ template: TEMPLATE, existing: null, dbInitialised: false, random: real });

describe("setup:local planRootEnv — a new developer", () => {
  it("creates .env from the template with no placeholder left and the local database kept", () => {
    const plan = created();
    expect(plan.action).toBe("created");
    expect(plan.text).not.toContain("CHANGE_ME");
    expect(plan.text).toContain("# header comment");
    const env = parsed(plan.text);
    expect(() => assertNoPlaceholders(env)).not.toThrow();
    const db = resolveDevDatabase(env);
    expect(db.port).toBe(54328);
    expect(db.database).toBe("hrms_dev");
    expect(db.ownerUser).toBe("postgres");
  });

  it("generates a URL-safe password for each of the three database roles, all different", () => {
    const env = parsed(created().text);
    const passwords = ["DATABASE_URL", "DATABASE_URL_PLATFORM", "DATABASE_URL_OWNER"].map((key) => new URL(env[key] ?? "").password);
    for (const password of passwords) expect(password).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(new Set(passwords).size).toBe(3);
  });

  it("generates the field keys in the format the parser requires", () => {
    const env = parsed(created().text);
    const encryption = env.FIELD_ENCRYPTION_KEYS ?? "";
    expect(encryption.startsWith("v1:")).toBe(true);
    expect(Buffer.from(encryption.slice(3), "base64")).toHaveLength(32);
    expect(Buffer.from(env.FIELD_HASH_KEY ?? "", "base64")).toHaveLength(32);
    expect(env.FIELD_ENCRYPTION_KEYS).not.toBe(`v1:${env.FIELD_HASH_KEY}`);
  });

  it("generates JWT and storage secrets of at least 32 characters, all different from one another", () => {
    const env = parsed(created().text);
    const secrets = [env.JWT_ACCESS_SECRET, env.JWT_REFRESH_SECRET, activeValue(created().text, "STORAGE_SIGNING_SECRET")];
    for (const secret of secrets) expect((secret ?? "").length).toBeGreaterThanOrEqual(32);
    expect(new Set(secrets).size).toBe(3);
  });

  it("sets the local log email provider and local document storage, and no SMTP or Neon value", () => {
    const text = created().text;
    expect(activeValue(text, "MFA_ENFORCEMENT")).toBe("off");
    expect(activeValue(text, "EMAIL_PROVIDER")).toBe("log");
    expect(activeValue(text, "STORAGE_PROVIDER")).toBe("local");
    expect(activeValue(text, "STORAGE_LOCAL_DIR")).toBe(".storage");
    expect(activeValue(text, "SMTP_URL")).toBeUndefined();
    expect(text).not.toMatch(/neon\.tech/i);
  });

  it("returns the variables it filled, never their values", () => {
    const plan = created();
    expect(plan.filled).toEqual(expect.arrayContaining([...GENERATED_KEYS]));
    for (const name of plan.filled) {
      const value = activeValue(plan.text, name) ?? "";
      expect(JSON.stringify(plan.filled)).not.toContain(value);
    }
  });

  it("generates the seed platform admin password and keeps the seed email", () => {
    const text = created().text;
    expect(activeValue(text, "SEED_PLATFORM_ADMIN_EMAIL")).toBe("admin@example.com");
    expect(activeValue(text, "SEED_PLATFORM_ADMIN_PASSWORD")).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });
});

describe("setup:local planRootEnv — an existing .env", () => {
  const complete = created().text;

  it("leaves a complete .env exactly as it is", () => {
    const plan = planRootEnv({ template: TEMPLATE, existing: complete, dbInitialised: true, random: counting });
    expect(plan.action).toBe("unchanged");
    expect(plan.filled).toEqual([]);
    expect(plan.text).toBe(complete);
  });

  it("is idempotent: planning again over its own output changes nothing", () => {
    const again = planRootEnv({ template: TEMPLATE, existing: complete, dbInitialised: false, random: counting });
    expect(again.action).toBe("unchanged");
    expect(again.text).toBe(complete);
  });

  it("fills only placeholders before any database exists, and keeps the developer's own values byte for byte", () => {
    const existing = [
      "DATABASE_URL=postgresql://hrms_app:CHANGE_ME_local_app@127.0.0.1:54328/hrms_dev",
      "DATABASE_URL_PLATFORM=postgresql://hrms_platform:CHANGE_ME_local_platform@127.0.0.1:54328/hrms_dev",
      "DATABASE_URL_OWNER=postgresql://postgres:CHANGE_ME_local_owner@127.0.0.1:54328/hrms_dev",
      "JWT_ACCESS_SECRET=my-own-access-secret-that-is-long-enough-123",
      "JWT_REFRESH_SECRET=CHANGE_ME_jwt_refresh_secret",
      "FIELD_ENCRYPTION_KEYS=CHANGE_ME_v1_key",
      "FIELD_HASH_KEY=CHANGE_ME_base64_32_bytes",
      "SEED_PLATFORM_ADMIN_EMAIL=me@example.com",
      "SEED_PLATFORM_ADMIN_PASSWORD=CHANGE_ME_platform_admin_password",
      "EMAIL_PROVIDER=smtp",
      "",
    ].join("\n");
    const plan = planRootEnv({ template: TEMPLATE, existing, dbInitialised: false, random: counting });
    expect(plan.action).toBe("updated");
    expect(activeValue(plan.text, "JWT_ACCESS_SECRET")).toBe("my-own-access-secret-that-is-long-enough-123");
    expect(activeValue(plan.text, "SEED_PLATFORM_ADMIN_EMAIL")).toBe("me@example.com");
    expect(activeValue(plan.text, "EMAIL_PROVIDER")).toBe("smtp");
    expect(plan.text).not.toContain("CHANGE_ME");
    expect(activeValue(plan.text, "JWT_REFRESH_SECRET")).not.toContain("CHANGE_ME");
  });

  it("refuses, naming the variables and not their values, when a database-bound value is missing and the database exists", () => {
    const existing = complete.replace(/^FIELD_HASH_KEY=.*$/m, "FIELD_HASH_KEY=CHANGE_ME_base64_32_bytes");
    let thrown: unknown;
    try {
      planRootEnv({ template: TEMPLATE, existing, dbInitialised: true, random: counting });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(SetupError);
    const message = (thrown as Error).message;
    expect(message).toContain("FIELD_HASH_KEY");
    expect(message).toContain("Nothing was changed");
    expect(message).not.toContain(activeValue(complete, "FIELD_ENCRYPTION_KEYS") ?? "unlikely");
    expect(message).not.toContain(activeValue(complete, "DATABASE_URL") ?? "unlikely");
  });

  it("still fills a missing non-bound secret when the database exists, because nothing encrypted depends on it", () => {
    const existing = complete.replace(/^JWT_REFRESH_SECRET=.*$/m, "");
    const plan = planRootEnv({ template: TEMPLATE, existing, dbInitialised: true, random: counting });
    expect(plan.action).toBe("updated");
    expect(plan.filled).toEqual(["JWT_REFRESH_SECRET"]);
    expect(activeValue(plan.text, "JWT_ACCESS_SECRET")).toBe(activeValue(complete, "JWT_ACCESS_SECRET"));
  });

  it("refuses to create a new .env when the database exists, because its credentials are gone", () => {
    expect(() => planRootEnv({ template: TEMPLATE, existing: null, dbInitialised: true, random: counting })).toThrow(SetupError);
  });

  it("adds a database password back into a URL that has none, keeping its host, port and database", () => {
    const existing = complete.replace(/^DATABASE_URL=.*$/m, "DATABASE_URL=postgresql://hrms_app@127.0.0.1:54328/hrms_dev");
    const plan = planRootEnv({ template: TEMPLATE, existing, dbInitialised: false, random: counting });
    const url = new URL(activeValue(plan.text, "DATABASE_URL") ?? "");
    expect(url.username).toBe("hrms_app");
    expect(url.password).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(url.port).toBe("54328");
    expect(url.pathname).toBe("/hrms_dev");
  });
});

describe("setup:local helpers", () => {
  it("withPassword keeps user, host, port and database", () => {
    expect(withPassword("postgresql://hrms_app:old@127.0.0.1:54328/hrms_dev", "new")).toBe("postgresql://hrms_app:new@127.0.0.1:54328/hrms_dev");
  });

  it("the web .env points the browser at the API port of the root .env", () => {
    const created = planWebEnv({ template: WEB_TEMPLATE, existing: null, apiPort: "4100" });
    expect(created.action).toBe("created");
    expect(activeValue(created.text, "NEXT_PUBLIC_API_URL")).toBe("http://localhost:4100");
  });

  it("the web .env the developer already has is never overwritten", () => {
    const existing = "NEXT_PUBLIC_API_URL=http://localhost:9999\n";
    const plan = planWebEnv({ template: WEB_TEMPLATE, existing, apiPort: "4000" });
    expect(plan.action).toBe("unchanged");
    expect(plan.text).toBe(existing);
  });

  it("reads the API port, defaulting to 4000", () => {
    expect(apiPortOf("API_PORT=4100\n")).toBe("4100");
    expect(apiPortOf("WEB_ORIGIN=x\n")).toBe("4000");
    expect(apiPortOf("API_PORT=abc\n")).toBe("4000");
  });
});

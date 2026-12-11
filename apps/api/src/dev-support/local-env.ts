// Planning the local `.env` files for `npm run setup:local` (developer onboarding). Pure: the text goes in and the new text
// comes out, so every rule is unit-tested without touching the disk (`setup-local.ts` does the I/O).
//
// Rules, in order of importance:
//  - An existing value is never replaced, unless it is a `CHANGE_ME` placeholder (or a database URL without a password).
//  - A value bound to the local database (its role passwords, the field keys, the seed admin password) is never generated
//    once that database exists: it would lock the developer out, or make encrypted rows unreadable. Refused with the
//    variable names, never their values.
//  - Every generated secret is independent random material from `crypto.randomBytes`, never printed.
import { randomBytes } from "node:crypto";

export class SetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SetupError";
  }
}

/** Source of random bytes. Injected so the tests can check the rules without real randomness. */
export type RandomSource = { bytes: (count: number) => Buffer };

export const cryptoRandom: RandomSource = { bytes: (count) => randomBytes(count) };

/** Variables whose value is the local database's own credential or key. Generated only while no database exists. */
export const DATABASE_BOUND_KEYS = [
  "DATABASE_URL",
  "DATABASE_URL_PLATFORM",
  "DATABASE_URL_OWNER",
  "FIELD_ENCRYPTION_KEYS",
  "FIELD_HASH_KEY",
  "SEED_PLATFORM_ADMIN_PASSWORD",
] as const;

/** Every variable this setup generates when it is missing or still a placeholder. */
export const GENERATED_KEYS = [...DATABASE_BOUND_KEYS, "JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "STORAGE_SIGNING_SECRET"] as const;

/** Local defaults added when a variable is absent (never overwritten). Each is what the code assumes in development anyway. */
export const LOCAL_DEFAULTS: readonly [string, string][] = [
  ["EMAIL_PROVIDER", "log"],
  ["STORAGE_PROVIDER", "local"],
  ["STORAGE_LOCAL_DIR", ".storage"],
  // The seed does not enrol an authenticator for the demo administrators, so with enforcement on they could not reach
  // core HR. Production refuses `off` (lib/env.ts), so this only ever applies on this machine.
  ["MFA_ENFORCEMENT", "off"],
];

const URL_KEYS = new Set<string>(["DATABASE_URL", "DATABASE_URL_PLATFORM", "DATABASE_URL_OWNER"]);
const DEFAULT_API_PORT = "4000";
const WEB_API_URL_KEY = "NEXT_PUBLIC_API_URL";

/** Reads `KEY=value` lines (not commented out). The last occurrence wins, as dotenv does. */
export const activeValue = (text: string, key: string): string | undefined => {
  let value: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match && match[1] === key) value = match[2]?.trim();
  }
  return value;
};

/** Replaces every active `KEY=` line, or appends one when there is none. Other lines, comments and order are untouched. */
export const setValue = (text: string, key: string, value: string): string => {
  const lines = text.split(/\r?\n/);
  let found = false;
  const updated = lines.map((line) => {
    if (new RegExp(`^${key}=`).test(line)) {
      found = true;
      return `${key}=${value}`;
    }
    return line;
  });
  if (found) return updated.join("\n");
  const body = text.replace(/\s*$/, "");
  return `${body}\n${key}=${value}\n`;
};

const hasPassword = (url: string): boolean => /^postgres(ql)?:\/\/[^:/@]+:[^@]+@/.test(url);

/** A value the setup must generate: absent, empty, a CHANGE_ME placeholder, or a database URL with no password. */
export const needsValue = (key: string, value: string | undefined): boolean => {
  if (value === undefined || value === "" || value.includes("CHANGE_ME")) return true;
  return URL_KEYS.has(key) && !hasPassword(value);
};

/** Random URL-safe password, 32 characters: safe in a `postgresql://` URL without encoding. */
export const generatePassword = (random: RandomSource): string => random.bytes(24).toString("base64url");

/** The `v1:<base64 32 bytes>` form `FIELD_ENCRYPTION_KEYS` needs; the parser checks the decoded length. */
export const generateFieldKeys = (random: RandomSource): string => `v1:${random.bytes(32).toString("base64")}`;

/** A base64 32-byte key, as `FIELD_HASH_KEY` expects. */
export const generateHashKey = (random: RandomSource): string => random.bytes(32).toString("base64");

/** Random signing secret of 32+ characters (the length the schema requires for `STORAGE_SIGNING_SECRET`). */
export const generateSecret = (random: RandomSource): string => random.bytes(48).toString("base64url");

/** Puts a new password into a `postgresql://user[:password]@host/...` URL, keeping user, host, port and database. */
export const withPassword = (url: string, password: string): string => {
  const match = /^(postgres(?:ql)?:\/\/[^:/@]+)(?::[^@]*)?(@.*)$/.exec(url);
  if (!match) throw new SetupError("A database URL in .env is not in the postgresql://user:password@host/database form.");
  return `${match[1]}:${password}${match[2]}`;
};

const generatedValue = (key: string, currentUrl: string | undefined, templateUrl: string | undefined, random: RandomSource): string => {
  if (URL_KEYS.has(key)) {
    const base = currentUrl && currentUrl !== "" ? currentUrl : templateUrl;
    if (!base) throw new SetupError(`${key} is missing from .env.example, so the setup cannot build it.`);
    return withPassword(base, generatePassword(random));
  }
  switch (key) {
    case "FIELD_ENCRYPTION_KEYS":
      return generateFieldKeys(random);
    case "FIELD_HASH_KEY":
      return generateHashKey(random);
    case "STORAGE_SIGNING_SECRET":
    case "JWT_ACCESS_SECRET":
    case "JWT_REFRESH_SECRET":
      return generateSecret(random);
    case "SEED_PLATFORM_ADMIN_PASSWORD":
      return generatePassword(random);
    default:
      throw new SetupError(`${key} has no generator.`);
  }
};

export type RootEnvPlan = {
  /** `created` when no .env existed, `updated` when values were filled in, `unchanged` otherwise. */
  action: "created" | "updated" | "unchanged";
  text: string;
  /** Variable names that were generated or defaulted. Never values. */
  filled: string[];
};

/**
 * Plans the root `.env`. `template` is `.env.example`; `existing` is the current `.env` or null; `dbInitialised` says whether
 * the local database already exists (apps/api/.dev-db). Throws a SetupError that names the variables when a database-bound
 * value would have to change against an existing database, or when the database exists but its `.env` is gone.
 */
export const planRootEnv = (input: { template: string; existing: string | null; dbInitialised: boolean; random: RandomSource }): RootEnvPlan => {
  const { template, existing, dbInitialised, random } = input;
  if (existing === null) {
    if (dbInitialised) {
      throw new SetupError(
        "The local database already exists, but there is no .env to go with it: the credentials that created it are gone, " +
          "so nothing can be generated safely. Restore your .env from a backup, or run `npm run db:local -- reset` (this deletes local data) and then `npm run setup:local`.",
      );
    }
    return fill(template, template, random, false, "created");
  }
  const missing = GENERATED_KEYS.filter((key) => needsValue(key, activeValue(existing, key)));
  const boundMissing = missing.filter((key) => (DATABASE_BOUND_KEYS as readonly string[]).includes(key));
  if (dbInitialised && boundMissing.length > 0) {
    throw new SetupError(
      `These .env values are missing or still placeholders, and the local database was created with other ones: ${boundMissing.join(", ")}. ` +
        "Nothing was changed. Put back the values that created the database (from a backup of .env), or run `npm run db:local -- reset` (this deletes local data) and then `npm run setup:local`.",
    );
  }
  return fill(existing, template, random, true, "updated");
};

const fill = (
  base: string,
  template: string,
  random: RandomSource,
  keepExisting: boolean,
  actionIfChanged: "created" | "updated",
): RootEnvPlan => {
  let text = base;
  const filled: string[] = [];
  const templateUrls = Object.fromEntries([...URL_KEYS].map((key) => [key, activeValue(template, key)]));
  for (const key of GENERATED_KEYS) {
    const current = activeValue(text, key);
    if (keepExisting && !needsValue(key, current)) continue;
    const value = generatedValue(key, current, templateUrls[key], random);
    text = setValue(text, key, value);
    filled.push(key);
  }
  const defaults: string[] = [];
  for (const [key, value] of LOCAL_DEFAULTS) {
    if (activeValue(text, key) === undefined) {
      text = setValue(text, key, value);
      defaults.push(key);
    }
  }
  // A fresh copy of the template keeps its own comments; a filled-in file keeps everything the developer wrote.
  const changed = filled.length > 0 || defaults.length > 0 || !keepExisting;
  return {
    action: changed ? actionIfChanged : "unchanged",
    text: text.endsWith("\n") ? text : `${text}\n`,
    filled: [...filled, ...defaults],
  };
};

export type WebEnvPlan = { action: "created" | "updated" | "unchanged"; text: string };

/** `apps/web/.env`: the browser must reach the API on the port the root `.env` says it listens on. */
export const planWebEnv = (input: { template: string; existing: string | null; apiPort: string }): WebEnvPlan => {
  const url = `http://localhost:${input.apiPort}`;
  if (input.existing === null) {
    const text = setValue(input.template, WEB_API_URL_KEY, url);
    return { action: "created", text };
  }
  if (activeValue(input.existing, WEB_API_URL_KEY) !== undefined) return { action: "unchanged", text: input.existing };
  return { action: "updated", text: setValue(input.existing, WEB_API_URL_KEY, url) };
};

/** The API port from the root `.env`, or the default. */
export const apiPortOf = (rootText: string): string => {
  const value = activeValue(rootText, "API_PORT");
  return value && /^\d+$/.test(value) ? value : DEFAULT_API_PORT;
};

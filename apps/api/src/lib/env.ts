import { z } from "zod";

const envObject = z.object({
  // `hrms_app` — row-level security applies. Tenant requests only.
  DATABASE_URL: z.string().min(1),
  // `hrms_platform` — BYPASSRLS. Login, /admin/*, /iclock/*, workers, seed.
  DATABASE_URL_PLATFORM: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(1),
  JWT_REFRESH_SECRET: z.string().min(1),
  COOKIE_DOMAIN: z.string().optional().default(""),
  WEB_ORIGIN: z.string().min(1),
  API_PORT: z.coerce.number().default(4000),
  // How many reverse proxies sit between the internet and this app (spec 28). 0 = none: `req.ip` is the socket's
  // address. Behind Railway/Render it is normally 1, so `req.ip` is the client in X-Forwarded-For instead of the
  // platform's proxy. Too low records the proxy's address on every audit row; too high lets a client choose its own
  // IP by forging the header — set it to the real number of hops and check an audit row after deploying.
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  // Background jobs (spec 29). The worker is its own process (`npm run worker`); `true` also runs one inside the
  // API process, for a small deployment with a single service. Both is harmless — claiming is safe across runners.
  RUN_WORKER_IN_API: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  // Jobs one worker runs at the same time.
  JOB_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(4),
  // Field-level encryption at rest (spec 27). "v1:<base64-32-bytes>,v2:<base64-32-bytes>,..." — the highest
  // version is used for new writes; every version stays readable. A KMS-backed provider replaces this one
  // when hosting is chosen; until then this is the only provider, dev and production alike.
  FIELD_ENCRYPTION_KEYS: z.string().min(1),
  // Separate key for the keyed-hash duplicate check (spec 27) — never the same key as encryption, so a
  // leaked hash key cannot help decrypt, and vice versa.
  FIELD_HASH_KEY: z.string().min(1),
  // Who may open the API description and Swagger UI at /api/openapi.json and /api/docs (spec 43).
  //   off    both answer 404, as if the feature did not exist. The default in production.
  //   admin  a signed-in platform admin only (tenant users 403, anonymous 401). The one production value to use.
  //   open   no sign-in. The default in development and test; refused when NODE_ENV=production.
  API_DOCS: z.enum(["off", "admin", "open"]).optional(),
  // Outbound email (spec 30). `log` writes a redacted line and sends nothing — the default in development and test.
  // `smtp` sends through SMTP_URL (nodemailer: smtp://user:pass@host:587 or smtps://…) and is the default in
  // production, so a deployment can never silently drop every email. The credentials live only here, never in the UI.
  EMAIL_PROVIDER: z.enum(["log", "smtp"]).optional(),
  SMTP_URL: z.string().min(1).optional(),
  EMAIL_FROM: z.string().min(3).default("HRMS <no-reply@localhost>"),
  // Breached-password check (spec 31, PLT-002). `hibp` asks the Have I Been Pwned range API — only the first five
  // characters of the password's SHA-1 leave the server. `off` skips it (the default under test, so no suite
  // reaches the internet).
  PASSWORD_BREACH_CHECK: z.enum(["hibp", "off"]).optional(),
  // When the service cannot be reached: `open` accepts the password and logs a warning (the default — a third-party
  // outage must not stop people setting a password); `closed` refuses it with "try again later".
  PASSWORD_BREACH_CHECK_FAILURE: z.enum(["open", "closed"]).default("open"),
  // TEMPORARY, local development and tests only: `true` accepts any new password of 4+ characters (no length-12 rule,
  // no name/common/breached checks — see `PasswordPolicyMode` in @hrms/shared). Hashing, sign-in, lockout and MFA are
  // unchanged, and existing passwords are not touched. Refused when NODE_ENV=production or when either database URL
  // is not on this machine, so a staging or production deployment cannot turn it on by mistake.
  AUTH_RELAXED_PASSWORD_POLICY: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  // Multi-factor authentication (spec 32, PLT-002). The `mfa_challenge` cookie is signed with its own secret, so a leaked
  // access-token secret cannot forge one. Required in production; elsewhere it is derived from JWT_ACCESS_SECRET.
  MFA_CHALLENGE_SECRET: z.string().min(32).optional(),
  // `on` makes a second factor mandatory for the roles PLT-002 names. `off` exists for the integration suite and for
  // local work on screens behind those roles; it is refused when NODE_ENV=production.
  MFA_ENFORCEMENT: z.enum(["on", "off"]).default("on"),
  // The name an authenticator app shows beside the account.
  MFA_ISSUER: z.string().min(1).max(60).default("HRMS"),
  // Document storage (spec 36, PRD §12 "Object storage"). `s3` is a private S3-compatible bucket (AWS, or MinIO through
  // S3_ENDPOINT) and the default in production; credentials come from the host's secret store through the AWS SDK's own
  // chain (AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY or a role), never from here. `local` keeps files on this machine's
  // disk behind signed links served by the API itself — development and tests only, refused in production.
  STORAGE_PROVIDER: z.enum(["local", "s3"]).optional(),
  STORAGE_LOCAL_DIR: z.string().min(1).default(".storage"),
  // Signs the local provider's upload and download links. Derived from JWT_ACCESS_SECRET when not set.
  STORAGE_SIGNING_SECRET: z.string().min(32).optional(),
  // Where a browser reaches this API — the local provider's links point here.
  API_PUBLIC_URL: z.string().url().optional(),
  S3_BUCKET: z.string().min(3).optional(),
  S3_REGION: z.string().min(1).optional(),
  S3_ENDPOINT: z.string().url().optional(),
  S3_FORCE_PATH_STYLE: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  // Virus scanning of uploads (spec 36). `eicar` detects only the EICAR test string and `noop` passes everything — both
  // exist for development and tests and refuse to run in production. The production scanner is not chosen yet
  // (todos.md); until it is, a production upload stays unavailable (it is quarantined once the scan retries run out).
  VIRUS_SCANNER: z.enum(["noop", "eicar"]).default("eicar"),
});

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** True only for a database URL whose host is this machine. Anything unparseable counts as not local. */
export const isLocalDatabaseUrl = (url: string): boolean => {
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
};

export const envSchema = envObject
  .superRefine((value, ctx) => {
    if (value.AUTH_RELAXED_PASSWORD_POLICY && value.NODE_ENV === "production") {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_RELAXED_PASSWORD_POLICY"],
        message: "AUTH_RELAXED_PASSWORD_POLICY=true is not allowed when NODE_ENV=production: it is for local development only. Remove it.",
      });
    } else if (
      value.AUTH_RELAXED_PASSWORD_POLICY &&
      !(isLocalDatabaseUrl(value.DATABASE_URL) && isLocalDatabaseUrl(value.DATABASE_URL_PLATFORM))
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_RELAXED_PASSWORD_POLICY"],
        message:
          "AUTH_RELAXED_PASSWORD_POLICY=true needs a database on this machine (localhost / 127.0.0.1): it is refused against a hosted database such as staging. Remove it.",
      });
    }
    // MFA_ENFORCEMENT=off is for one developer's machine only. Production refuses it above; this also stops a staging
    // deployment that forgot NODE_ENV=production (which defaults to development) from inheriting it from a copied .env.
    if (
      value.MFA_ENFORCEMENT === "off" &&
      !(
        (value.NODE_ENV === "development" || value.NODE_ENV === "test") &&
        isLocalDatabaseUrl(value.DATABASE_URL) &&
        isLocalDatabaseUrl(value.DATABASE_URL_PLATFORM)
      )
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["MFA_ENFORCEMENT"],
        message:
          "MFA_ENFORCEMENT=off is for local development only: it needs NODE_ENV=development and databases on this machine (localhost / 127.0.0.1). Set MFA_ENFORCEMENT=on for any other environment.",
      });
    }
    const provider = value.EMAIL_PROVIDER ?? (value.NODE_ENV === "production" ? "smtp" : "log");
    if (provider === "smtp" && !value.SMTP_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_URL"],
        message: "SMTP_URL is required when EMAIL_PROVIDER=smtp (the default in production). Set EMAIL_PROVIDER=log to send nothing.",
      });
    }
    if (value.NODE_ENV === "production" && !value.MFA_CHALLENGE_SECRET) {
      ctx.addIssue({ code: "custom", path: ["MFA_CHALLENGE_SECRET"], message: "MFA_CHALLENGE_SECRET (32+ characters) is required when NODE_ENV=production." });
    }
    if (value.NODE_ENV === "production" && value.MFA_ENFORCEMENT === "off") {
      ctx.addIssue({
        code: "custom",
        path: ["MFA_ENFORCEMENT"],
        message: "MFA_ENFORCEMENT=off is not allowed when NODE_ENV=production: Super Admin and Payroll Admin must use a second factor.",
      });
    }
    if (value.NODE_ENV === "production" && value.STORAGE_PROVIDER === "local") {
      ctx.addIssue({
        code: "custom",
        path: ["STORAGE_PROVIDER"],
        message: "STORAGE_PROVIDER=local is not allowed when NODE_ENV=production: documents must live in the private, encrypted bucket. Use s3.",
      });
    }
    if (value.NODE_ENV === "production" && value.API_DOCS === "open") {
      ctx.addIssue({
        code: "custom",
        path: ["API_DOCS"],
        message:
          'API_DOCS=open is not allowed when NODE_ENV=production: it would publish the API description without a sign-in. Use "admin" or "off".',
      });
    }
  })
  .transform((value) => ({
    ...value,
    API_DOCS: value.API_DOCS ?? (value.NODE_ENV === "production" ? ("off" as const) : ("open" as const)),
    EMAIL_PROVIDER: value.EMAIL_PROVIDER ?? (value.NODE_ENV === "production" ? ("smtp" as const) : ("log" as const)),
    PASSWORD_BREACH_CHECK: value.PASSWORD_BREACH_CHECK ?? (value.NODE_ENV === "test" ? ("off" as const) : ("hibp" as const)),
    STORAGE_PROVIDER: value.STORAGE_PROVIDER ?? (value.NODE_ENV === "production" ? ("s3" as const) : ("local" as const)),
    API_PUBLIC_URL: (value.API_PUBLIC_URL ?? `http://localhost:${value.API_PORT}`).replace(/\/+$/, ""),
  }));

export const env = envSchema.parse(process.env);

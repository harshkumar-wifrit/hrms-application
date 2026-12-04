// Deliberately minimal: this config exists to keep the two database clients apart (spec 23). `tsc` is
// still the real type check (`npm run lint` runs both). Add general rules here only as a decision.
import tseslint from "typescript-eslint";

const TESTS = ["**/*.test.ts", "src/integration/**", "src/test-support/**"];

// Modules that legitimately cross tenants: login, the platform console, the device registry, the job queue console, the platform admins list.
const PLATFORM_MODULES = ["src/modules/auth/**", "src/modules/tenants/**", "src/modules/devices/**", "src/modules/jobs/**", "src/modules/platform-admins/**"];

// The queue machinery claims jobs across every tenant, so these files (and only these) in src/jobs/ may use
// platformPrisma. Anything else there — above all a job handler — runs for one tenant and uses tenantPrisma.
const JOB_MACHINERY = ["src/jobs/queue.ts", "src/jobs/runner.ts", "src/jobs/scheduler.ts", "src/jobs/health.ts"];

// Matches the specifier text, so it must cover `./prisma.js` and `../prisma.js` (a file inside lib/) as well as
// `../../lib/prisma.js` — a `**/lib/prisma.js` glob does not, and lib/ files were silently exempt.
const PRISMA_MODULE = "(^|/)prisma\\.js$";

const appClient = {
  regex: PRISMA_MODULE,
  importNames: ["appPrisma"],
  message:
    "appPrisma is the raw hrms_app client — it has no tenant scoping and sets no app.tenant_id. " +
    "Use tenantPrisma / tenantTransaction from lib/tenant-scope.js.",
};

const platformClient = {
  regex: PRISMA_MODULE,
  importNames: ["platformPrisma"],
  message:
    "platformPrisma bypasses row-level security — it is for login, /admin/*, /iclock/*, workers and the seed only. " +
    "Tenant code uses tenantPrisma / tenantTransaction from lib/tenant-scope.js.",
};

const privateClient = {
  group: ["**/generated/prisma/client.js"],
  importNames: ["PrismaClient"],
  message: "Do not construct a PrismaClient here — every client is created in lib/prisma.js, once per database role.",
};

export default tseslint.config(
  { ignores: ["dist/**", "src/generated/**"] },
  {
    files: ["src/**/*.ts"],
    languageOptions: { parser: tseslint.parser },
    rules: {
      // Everywhere: only tenant-scope.ts (and tests, which assert on it) may touch the raw hrms_app client.
      "no-restricted-imports": ["error", { patterns: [appClient] }],
      // A tenantPrisma.$transaction() would not set app.tenant_id: tenantTransaction() does.
      "no-restricted-properties": [
        "error",
        {
          object: "tenantPrisma",
          property: "$transaction",
          message: "Use tenantTransaction(fn) from lib/tenant-scope.js — it sets app.tenant_id for the transaction.",
        },
      ],
    },
  },
  {
    // Tenant code: everything in modules/ except the platform modules, plus the tenant gate and scope helper.
    files: ["src/modules/**/*.ts", "src/middleware/with-tenant.ts", "src/lib/access/scope.ts"],
    ignores: [...PLATFORM_MODULES, ...TESTS],
    rules: {
      "no-restricted-imports": ["error", { patterns: [appClient, platformClient, privateClient] }],
    },
  },
  {
    // Job code other than the queue machinery (spec 29): a handler must not reach across tenants.
    files: ["src/jobs/**/*.ts"],
    ignores: [...JOB_MACHINERY, ...TESTS],
    rules: {
      "no-restricted-imports": ["error", { patterns: [appClient, platformClient, privateClient] }],
    },
  },
  {
    // The one file allowed to import the raw hrms_app client, and the tests/harness that assert on it.
    files: ["src/lib/tenant-scope.ts", ...TESTS],
    rules: { "no-restricted-imports": "off" },
  },
  {
    // Tests mention the banned call in order to prove it is banned.
    files: TESTS,
    rules: { "no-restricted-properties": "off" },
  },
);

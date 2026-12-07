// Runs first in every integration worker (vitest `setupFiles`), before any test file imports the app.
// `prisma.ts` and `env.ts` read process.env at import time and dotenv never overrides a variable that
// is already set, so the order here is the whole safety story: load .env, check the rules against the
// untouched environment, and only then point the app's database variables at the test database.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import "../lib/load-env.js";
import { resolveTestEnv } from "./embedded-db.js";
import { assertSafeTestDatabase } from "./safety.js";

// Same resolution as global-setup.ts (both derive the URLs from embedded-db.ts, so no environment has to
// be inherited from the main process): the embedded URLs, or the Neon test branch from .env.
const { testUrl, appUrl, platformUrl } = assertSafeTestDatabase(resolveTestEnv(process.env).env);
// The app under test connects exactly as in production: as the two runtime roles...
process.env.DATABASE_URL = appUrl;
process.env.DATABASE_URL_PLATFORM = platformUrl;
// ...while the factories and cleanup use the owner, which bypasses row-level security on purpose.
process.env.DATABASE_URL_OWNER = testUrl;
// The tests send X-Forwarded-For to prove it is NOT believed; that only holds with no trusted proxy, whatever the
// developer's own .env says (spec 28).
process.env.TRUST_PROXY_HOPS = "0";
// Every suite signs in as Super Admin or a platform admin, who would otherwise be held to a second factor (spec 32). The
// spec 32 file turns enforcement back on for itself.
process.env.MFA_ENFORCEMENT = "off";
// The suites assert the production password policy, whatever the developer's own .env says (the relaxed development
// policy is unit-tested with an explicit mode).
process.env.AUTH_RELAXED_PASSWORD_POLICY = "false";
// Documents (spec 36) go to the local disk under a fresh temporary folder, never the developer's own `.storage`, and
// the scanner is the EICAR test one whatever .env says.
process.env.STORAGE_PROVIDER = "local";
process.env.STORAGE_LOCAL_DIR = mkdtempSync(path.join(tmpdir(), "hrms-int-storage-"));
process.env.VIRUS_SCANNER = "eicar";
// No automated test may hand a message to a real mail server, whatever the developer's own .env says (spec 45 found a
// developer .env with EMAIL_PROVIDER=smtp, which the real-queue email test then used). Every email in the suites goes
// to the redacted log provider, or to a test's own capturing provider.
process.env.EMAIL_PROVIDER = "log";
delete process.env.SMTP_URL;

import { mergeConfig } from "vitest/config";
import base from "./vitest.integration.config";

// `npm run test:integration:neon` (fix 02): the same suite against the Neon test branch from .env, the
// slower check run before merging a spec that touches migrations, RLS, tenant scoping or the pooler.
// Set here rather than on the command line so it works the same in cmd, PowerShell and bash. It is set
// on this process (global setup) and in `test.env` (each worker), so no worker has to inherit it.
process.env.TEST_DB = "neon";

export default mergeConfig(base, { test: { env: { TEST_DB: "neon" } } });

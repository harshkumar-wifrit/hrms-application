import { defineConfig } from "vitest/config";

// Spec 42 §3 performance baseline (PRD §14 / D-8). Same embedded-Postgres harness as the integration suite (the app
// connects as hrms_app under row-level security, exactly as in production), but only the *.perf.test.ts files, one
// worker, so nothing else competes for the machine while it measures. Run: npm run perf:baseline --workspace=apps/api
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.perf.test.ts"],
    exclude: ["node_modules/**", "dist/**"],
    globalSetup: ["./src/test-support/global-setup.ts"],
    setupFiles: ["./src/test-support/setup-env.ts"],
    maxWorkers: 1,
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 600_000,
  },
});

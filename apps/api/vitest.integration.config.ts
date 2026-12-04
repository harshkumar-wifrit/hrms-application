import { defineConfig } from "vitest/config";

// Real-Postgres tests (spec 22). Kept out of `npm run test` so that stays DB-free and fast.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.int.test.ts"],
    exclude: ["node_modules/**", "dist/**"],
    globalSetup: ["./src/test-support/global-setup.ts"],
    setupFiles: ["./src/test-support/setup-env.ts"],
    // Neon's pooled connection limit is small; each file creates its own tenants so files are independent.
    maxWorkers: 2,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});

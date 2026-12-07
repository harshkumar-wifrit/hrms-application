import type { NextConfig } from "next";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const worktreeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const dependencyRoot = resolve(worktreeRoot, "../..");

const nextConfig: NextConfig = {
  // The relaxed development password policy (see apps/web/src/lib/password-policy.ts). Inlined into the client bundle;
  // only `next dev` (NODE_ENV=development) can turn it on, so a production build always ships the strict policy.
  env: {
    AUTH_RELAXED_PASSWORD_POLICY:
      process.env.NODE_ENV === "development" && process.env.AUTH_RELAXED_PASSWORD_POLICY === "true" ? "true" : "false",
  },
  // Local verification builds set NEXT_DIST_DIR so they never overwrite the .next of a running server.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  transpilePackages: ["@hrms/shared"],
  // The isolated worktree reuses the root install through a junction. Turbopack's allowed
  // filesystem root must contain that junction target, while the package alias must still
  // resolve to this worktree's own shared contract rather than the sibling worktree's copy.
  turbopack: {
    root: dependencyRoot,
    resolveAlias: {
      "@hrms/shared": "../../packages/shared/src/index.ts",
    },
  },
};

export default nextConfig;

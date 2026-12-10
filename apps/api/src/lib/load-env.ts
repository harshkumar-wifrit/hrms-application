import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

// apps/api runs with its own workspace directory as cwd, but the shared .env lives at the repo root.
// Must be the first import anywhere in the entry point: ESM evaluates imports in source order, so
// any module that reads process.env at its own top level (e.g. lib/env.ts) needs this side effect
// to have already run before it does.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
dotenv.config({ path: path.join(repoRoot, ".env") });
// The Neon test branch's URLs (`npm run test:integration:neon`, fix 02) live in their own git-ignored file, read only when
// TEST_DB=neon. dotenv never overrides a variable already set, so a shell export still wins.
if (process.env.TEST_DB?.trim() === "neon") {
  dotenv.config({ path: path.join(repoRoot, ".env.neon-test.local") });
}

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Spec 26a: after this spec, a session's primary `role` label may be read in exactly three places — the
 * sidebar label, the platform/tenant split, and the main-role select (which reads the EDITED user's role,
 * not the signed-in session's, so it never matches `.user.role`). Everywhere else must gate on granted
 * permissions (`lib/access.ts`); reading the primary role instead is how a scoped user's screen goes back
 * to being invisible to them even though their grants say otherwise. This walks every source file and
 * fails if a new `<something>.user.role` read shows up outside the allowlist below.
 */
const ALLOWLIST = new Set([
  "app/(auth)/login/login-form.tsx",
  "lib/landing.ts", // the platform/tenant split, moved out of the sign-in form so the set-up page can share it
  "lib/require-session.ts",
  "lib/nav-config.ts",
  "app/admin/layout.tsx",
  "app/(dashboard)/layout.tsx",
  "components/shell/sidebar-content.tsx",
]);

const SRC_ROOT = path.resolve(__dirname, "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    if (!/\.(ts|tsx)$/.test(entry.name)) return [];
    if (/\.test\.tsx?$/.test(entry.name)) return [];
    return [full];
  });
}

describe("session.user.role stays out of web gates (spec 26a)", () => {
  it("is read only in the sidebar label and the platform/tenant split", () => {
    const offenders = sourceFiles(SRC_ROOT)
      .map((file) => ({ rel: path.relative(SRC_ROOT, file).replace(/\\/g, "/"), content: readFileSync(file, "utf8") }))
      .filter(({ rel, content }) => !ALLOWLIST.has(rel) && /\.user\.role\b/.test(content))
      .map(({ rel }) => rel);

    expect(offenders).toEqual([]);
  });
});

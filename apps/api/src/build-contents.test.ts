// Fix 03: the production build compiles everything under src/ that tsconfig.build.json does not exclude. This runs
// the real compiler's file listing, so a fixture or test helper placed beside the code it tests fails here by name
// instead of shipping in the artifact.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = `${apiRoot.replaceAll("\\", "/")}/src/`;
// tsc is resolved through Node and run with this process's own node binary, because `npx` is `npx.cmd` on
// Windows. The package's exports map hides bin/tsc, so the path comes from its package.json.
const require = createRequire(import.meta.url);
const tscBin = path.join(path.dirname(require.resolve("typescript/package.json")), (require("typescript/package.json") as { bin: { tsc: string } }).bin.tsc);

const TEST_ONLY = [/\.test\.ts$/, /\.int\.test\.ts$/, /\.fixtures?\.ts$/, /\/test-support\//, /\/dev-support\//];

const listBuildFiles = async () => {
  const { stdout } = await run(process.execPath, [tscBin, "-p", "tsconfig.build.json", "--listFilesOnly"], {
    cwd: apiRoot,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim().replaceAll("\\", "/"))
    .filter((file) => file.startsWith(srcRoot));
};

describe("the production build contains no test-only code", () => {
  it("lists no test, fixture or test-support file under src/", async () => {
    const files = await listBuildFiles();
    // Guards the guard: an empty or mis-filtered listing would pass vacuously.
    expect(files.length).toBeGreaterThan(50);

    const offenders = files.filter((file) => TEST_ONLY.some((pattern) => pattern.test(file)));
    expect(
      offenders,
      `Test-only code is part of the production build: ${offenders.join(", ")}. Test-only code belongs in apps/api/src/test-support/ (fixtures/ for data), which the build excludes; the local dev database's scripts in dev-support/.`,
    ).toEqual([]);
  }, 30_000);

  // Fix 06: the local Postgres is a devDependency. A production build that imports it would fail to start (or,
  // worse, start a database), so no file the build compiles may name it.
  it("has no file that imports embedded-postgres", async () => {
    const files = await listBuildFiles();
    const offenders = files.filter((file) => /["'`](embedded-postgres|@embedded-postgres\/[^"'`]+)["'`]/.test(readFileSync(file, "utf8")));
    expect(offenders, `Production code imports embedded-postgres: ${offenders.join(", ")}.`).toEqual([]);
  }, 30_000);
});

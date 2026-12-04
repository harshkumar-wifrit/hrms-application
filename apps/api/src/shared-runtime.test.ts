// Fix 04: @hrms/shared has no build — it is loaded as TypeScript source by tsc, tsx/Vitest, Next and plain Node. Vitest
// and tsx resolve `./enums.js` or an extensionless `./enums` happily, so only real Node shows the problem: the
// production API (`node dist/index.js`) crashes at boot. This spawns real Node from the API directory, the way the
// built server resolves the package.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const run = promisify(execFile);
const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const KNOWN_RUNTIME_EXPORTS = ["Role", "deriveModuleStatus", "reasonSchema"];

describe("@hrms/shared loads under plain Node", () => {
  it("imports from apps/api and exposes its runtime exports", async () => {
    const script = `import('@hrms/shared').then((m) => console.log(JSON.stringify(Object.keys(m))))`;
    let stdout: string;
    try {
      ({ stdout } = await run(process.execPath, ["-e", script], { cwd: apiRoot }));
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr ?? String(error);
      throw new Error(
        `Plain Node cannot load @hrms/shared. Shared files must import their siblings as "./name.ts" — a ".js" or extensionless specifier works in Vitest and tsx but breaks the production start.\n${stderr}`,
      );
    }
    const keys = JSON.parse(stdout) as string[];
    for (const name of KNOWN_RUNTIME_EXPORTS) expect(keys).toContain(name);
  }, 30_000);
});

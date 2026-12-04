// Starts Vitest from a canonical path. Usage (from a workspace): node ../../scripts/vitest.mjs run [vitest args…]
//
// Why: on Windows a process started with a lower-case drive letter in its cwd (`c:\…`, which VS Code and other tools
// do) makes npm/npx load Vitest as `file:///c:/…`, and the test worker then evaluates its runner module under that
// URL. The Vite server, however, externalizes a test file's `import "vitest"` to `file:///C:/…`. Node's ESM cache is
// keyed by the exact URL, so the test file gets a SECOND copy of the runner module, one the worker never initialised,
// and collection dies in `describe()` with "Cannot read properties of undefined (reading 'config')". Which shell
// started the run decided it, so it looked intermittent. Upper-casing the drive letter of the cwd and of Vitest's entry
// gives both sides the same URL. Elsewhere this is a plain pass-through.
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const canonical = (p) => (process.platform === "win32" ? p.replace(/^[a-z]:/, (drive) => drive.toUpperCase()) : p);

process.chdir(canonical(process.cwd()));
const require = createRequire(path.join(process.cwd(), "package.json"));
const entry = canonical(path.join(path.dirname(require.resolve("vitest/package.json")), "vitest.mjs"));
await import(pathToFileURL(entry).href);

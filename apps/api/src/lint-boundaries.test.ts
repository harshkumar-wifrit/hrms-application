// Spec 23: which code may import which database client is enforced by ESLint (eslint.config.mjs). This
// runs the real config over snippets at real paths, so loosening the rule fails a test, not just a review.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const eslint = new ESLint({ cwd: apiRoot });

const lint = async (filePath: string, code: string) => {
  const [result] = await eslint.lintText(code, { filePath: path.join(apiRoot, filePath) });
  return result!.messages.filter((message) => message.ruleId !== null);
};

const importPlatform = 'import { platformPrisma } from "../../lib/prisma.js";\nexport const x = () => platformPrisma.employee.findMany();\n';
const importApp = 'import { appPrisma } from "../../lib/prisma.js";\nexport const x = () => appPrisma.employee.findMany();\n';

describe("AC-01 platformPrisma stays out of tenant code", () => {
  it.each([
    "src/modules/core-hr/employee-service.ts",
    "src/modules/core-hr/some-new-file.ts",
    "src/modules/settings/company-service.ts",
    // Not built yet — a new module is restricted by default, not by remembering to list it.
    "src/modules/attendance/service.ts",
    "src/modules/ess/service.ts",
  ])("importing platformPrisma from %s is a lint error", async (file) => {
    const messages = await lint(file, importPlatform);
    expect(messages.map((message) => message.ruleId)).toEqual(["no-restricted-imports"]);
    expect(messages[0]!.message).toMatch(/platformPrisma/);
    // ESLint runs once per file; under parallel load one run passes the 5 s default (B-09). The assertion is unchanged.
  }, 30_000);

  // The specifier is the one the file would really write: the rule matches import text, so a lib/ file that
  // imports `../prisma.js` must be caught as surely as a module that imports `../../lib/prisma.js`.
  it.each([
    ["src/middleware/with-tenant.ts", "../lib/prisma.js"],
    ["src/lib/access/scope.ts", "../prisma.js"],
  ])("the tenant gate / scope helper %s may not import it either", async (file, specifier) => {
    const messages = await lint(file, `import { platformPrisma } from "${specifier}";\nexport const x = platformPrisma;\n`);
    expect(messages.map((message) => message.ruleId)).toEqual(["no-restricted-imports"]);
    expect(messages[0]!.message).toMatch(/platformPrisma/);
  });

  it.each([
    "src/modules/auth/service.ts",
    "src/modules/tenants/service.ts",
    "src/modules/devices/service.ts",
    "src/modules/jobs/service.ts",
    "src/lib/audit.ts",
  ])("the platform code in %s may import it", async (file) => {
    const code = file.startsWith("src/lib") ? importPlatform.replace("../../lib/prisma.js", "./prisma.js") : importPlatform;
    expect(await lint(file, code)).toEqual([]);
  });

  // Spec 29: the queue machinery claims jobs across tenants, but a job handler runs for one tenant.
  it.each(["src/jobs/handlers/send-email.ts", "src/jobs/handlers/index.ts", "src/jobs/some-new-file.ts", "src/jobs/enqueue.ts"])(
    "importing platformPrisma from %s is a lint error",
    async (file) => {
      const messages = await lint(file, importPlatform);
      expect(messages.map((message) => message.ruleId)).toEqual(["no-restricted-imports"]);
      expect(messages[0]!.message).toMatch(/platformPrisma/);
    },
  );

  it.each(["src/jobs/queue.ts", "src/jobs/runner.ts", "src/jobs/scheduler.ts", "src/jobs/health.ts"])(
    "the job queue machinery in %s may import it",
    async (file) => {
      expect(await lint(file, importPlatform.replace("../../lib/prisma.js", "../lib/prisma.js"))).toEqual([]);
    },
  );

  it("a tenant module cannot build its own client from the generated package", async () => {
    const messages = await lint(
      "src/modules/core-hr/employee-service.ts",
      'import { PrismaClient } from "../../generated/prisma/client.js";\nexport const x = new PrismaClient({} as never);\n',
    );
    expect(messages.map((message) => message.ruleId)).toEqual(["no-restricted-imports"]);
  });

  it("importing the Prisma namespace and types from the generated package is fine", async () => {
    expect(
      await lint("src/modules/core-hr/employee-service.ts", 'import { Prisma } from "../../generated/prisma/client.js";\nexport const x = Prisma;\n'),
    ).toEqual([]);
  });
});

describe("AC-01 appPrisma (the raw hrms_app client) is for tenant-scope.ts only", () => {
  it.each(["src/modules/core-hr/employee-service.ts", "src/modules/tenants/service.ts", "src/modules/auth/service.ts"])(
    "importing it from %s is a lint error",
    async (file) => {
      const messages = await lint(file, importApp);
      expect(messages.map((message) => message.ruleId)).toEqual(["no-restricted-imports"]);
      expect(messages[0]!.message).toMatch(/appPrisma/);
    },
  );

  it("tenant-scope.ts itself may import it", async () => {
    expect(await lint("src/lib/tenant-scope.ts", 'import { appPrisma } from "./prisma.js";\nexport const x = appPrisma;\n')).toEqual([]);
  });

  it("a lib/ subfolder file cannot import it with a short relative specifier", async () => {
    const messages = await lint("src/lib/access/scope.ts", 'import { appPrisma } from "../prisma.js";\nexport const x = appPrisma;\n');
    expect(messages.map((message) => message.ruleId)).toEqual(["no-restricted-imports"]);
    expect(messages[0]!.message).toMatch(/appPrisma/);
  });

  it("another lib/ file cannot import it either", async () => {
    const messages = await lint("src/lib/audit.ts", 'import { appPrisma } from "./prisma.js";\nexport const x = appPrisma;\n');
    expect(messages.map((message) => message.ruleId)).toEqual(["no-restricted-imports"]);
  });
});

describe("AC-01 tenantPrisma.$transaction is banned in favour of tenantTransaction", () => {
  const call = 'import { tenantPrisma } from "../../lib/tenant-scope.js";\nexport const x = () => tenantPrisma.$transaction(async () => 1);\n';

  it("is a lint error in a tenant module", async () => {
    const messages = await lint("src/modules/core-hr/org-service.ts", call);
    expect(messages.map((message) => message.ruleId)).toEqual(["no-restricted-properties"]);
    expect(messages[0]!.message).toMatch(/tenantTransaction/);
  });

  it("tenantTransaction itself is fine", async () => {
    expect(
      await lint(
        "src/modules/core-hr/org-service.ts",
        'import { tenantTransaction } from "../../lib/tenant-scope.js";\nexport const x = () => tenantTransaction(async () => 1);\n',
      ),
    ).toEqual([]);
  });
});

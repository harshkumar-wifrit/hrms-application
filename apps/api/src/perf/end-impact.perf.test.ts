import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Role } from "@hrms/shared";
import { ATTENDANCE_RULES_DEFAULTS } from "../lib/policy/types/attendance-rules.js";
import { cleanupCreated, createTenant, createUser, tokenFor } from "../test-support/factories.js";
import { createClient, startTestServer, type ApiClient, type ErrorBody, type TestServer } from "../test-support/http.js";
import { ownerPrisma } from "../test-support/owner-prisma.js";

// Spec 50 End Policy impact at representative headcounts. The endpoint walks every active employee and resolves the
// policy each employee has on two dates, so its cost grows with headcount; this measures it through the real API.
// Results are written to .perf-results/end-impact.json for context/perf-baseline.md.
const SIZES = (process.env.END_IMPACT_SIZES ?? "100,500,1000").split(",").map(Number);

type Impact = { affectedEmployees: number | null; webAttendanceEmployees: number | null; uncoveredFrom: string | null; issues: string[] };

describe("Spec 50 End Policy impact at representative headcounts", { timeout: 900_000 }, () => {
  let server: TestServer;
  beforeAll(async () => { server = await startTestServer(); });
  afterAll(async () => { await server?.close(); await cleanupCreated(); });

  it("answers within a bounded time at each headcount, and counts every employee who loses cover", async () => {
    const results: Array<Record<string, number | string>> = [];
    for (const size of SIZES) {
      const tenant = await createTenant({ timezone: "UTC" });
      const hr = (await createUser(tenant, Role.Hr)).user;
      const client: ApiClient = createClient(server.baseUrl, tokenFor(hr));
      const version = await ownerPrisma.policyVersion.create({ data: {
        tenantId: tenant.id, policyType: "attendance_rules", scopeType: "none", scopeId: "", version: 1,
        effectiveFrom: new Date("2026-01-01T00:00:00Z"), config: ATTENDANCE_RULES_DEFAULTS,
        status: "active", changeReason: "End-impact headcount benchmark", createdBy: hr.id, approvedBy: hr.id,
      } });
      await ownerPrisma.employee.createMany({
        data: Array.from({ length: size }, (_, index) => ({
          tenantId: tenant.id,
          legalEntityId: tenant.legalEntityId,
          code: `IMP-${index}`,
          name: `Impact ${index} ${tenant.marker}`,
          email: `impact-${index}-${tenant.marker}@${tenant.marker}.test.example`,
          joinedAt: new Date("2024-01-15T00:00:00.000Z"),
          status: "active" as const,
        })),
      });

      // The fixture adds its own active employee records, so compare with what the database holds, not with `size` alone.
      const activeEmployees = await ownerPrisma.employee.count({ where: { tenantId: tenant.id, status: "active" } });
      const started = performance.now();
      const response = await client.get<Impact & ErrorBody>(`/api/settings/policies/versions/${version.id}/end-impact?effectiveFrom=2027-01-01`);
      const elapsedMs = performance.now() - started;
      expect(response.status, response.text).toBe(200);
      // Every employee's only cover is this company-wide version, so ending it on 1 Jan 2027 uncovers all of them.
      expect(activeEmployees).toBeGreaterThanOrEqual(size);
      expect(response.body.affectedEmployees).toBe(activeEmployees);
      expect(response.body.uncoveredFrom).toBe("2027-01-01");
      results.push({ employees: activeEmployees, responseMs: Math.round(elapsedMs), affectedEmployees: response.body.affectedEmployees ?? -1 });
    }

    const outDir = resolve(process.cwd(), ".perf-results");
    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, "end-impact.json"), `${JSON.stringify({ sizes: SIZES, results }, null, 2)}\n`);
    console.log("End Policy impact:", results);
  });
});

import { describe, expect, it, vi } from "vitest";
import { EMPLOYEE_ID_FORMAT_DEFAULTS, type EmployeeIdFormat } from "../../lib/policy/types/employee-id-format.js";
import { issueEmployeeCode, previewEmployeeCode, resolveCodeFormat, seriesOf } from "./employee-code.js";

const ACM: EmployeeIdFormat = { schemaVersion: 1, prefix: "ACM", separator: "-", padLength: 4, startAt: 1 };

/**
 * A transaction double for the counter: `UPDATE … RETURNING` hands out `counter + 1` (or `startAt`), and the
 * jump query reports `highest`. `taken` are codes already on employees.
 */
const counterTx = (options: { counter?: number; taken?: string[]; highest?: number; versions?: unknown[] } = {}) => {
  let counter = options.counter ?? 0;
  const taken = new Set((options.taken ?? []).map((code) => code.toUpperCase()));
  const executeRaw = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?");
    // The jump: GREATEST("lastValue", highest)
    if (sql.includes('GREATEST("lastValue", ')) counter = Math.max(counter, Number(values[0]));
    return 1;
  });
  const queryRaw = vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?");
    if (sql.includes("RETURNING")) {
      counter = Math.max(counter + 1, Number(values[0]));
      return [{ lastValue: counter }];
    }
    if (sql.includes("MAX(substring")) return [{ highest: options.highest ?? null }];
    return [{ lastValue: counter }];
  });
  return {
    tx: {
      $executeRaw: executeRaw,
      $queryRaw: queryRaw,
      employee: {
        findFirst: vi.fn(async ({ where }: { where: { code: { equals: string } } }) =>
          taken.has(where.code.equals.toUpperCase()) ? { id: "someone" } : null,
        ),
      },
      policyVersion: { findMany: vi.fn(async () => options.versions ?? []) },
    } as never,
    executeRaw,
  };
};

describe("seriesOf", () => {
  it("is the prefix and separator, upper case — the counter is per series, compared without case", () => {
    expect(seriesOf(ACM)).toBe("ACM-");
    expect(seriesOf({ ...ACM, prefix: "acm", separator: "" })).toBe("ACM");
  });
});

describe("issueEmployeeCode (spec 34)", () => {
  it("issues startAt first, then the next number, padded to the format", async () => {
    const { tx } = counterTx();
    expect(await issueEmployeeCode(tx, "t1", { ...ACM, startAt: 142 })).toBe("ACM-0142");
    expect(await issueEmployeeCode(tx, "t1", { ...ACM, startAt: 142 })).toBe("ACM-0143");
  });

  it("creates the series row first with ON CONFLICT DO NOTHING, so two first codes cannot fail each other", async () => {
    const { tx, executeRaw } = counterTx();
    await issueEmployeeCode(tx, "t1", ACM);
    const firstSql = (executeRaw.mock.calls[0]![0] as TemplateStringsArray).join("?");
    expect(firstSql).toContain("ON CONFLICT");
    expect(firstSql).toContain("DO NOTHING");
  });

  it("jumps past the highest number already used by a typed or older code in the series", async () => {
    const { tx } = counterTx({ taken: ["ACM-0001"], highest: 87 });
    expect(await issueEmployeeCode(tx, "t1", ACM)).toBe("ACM-0088");
  });

  it("gives up with a 409 rather than looping when every attempt clashes", async () => {
    const taken = Array.from({ length: 20 }, (_, i) => `ACM-${String(i + 1).padStart(4, "0")}`);
    const { tx } = counterTx({ taken, highest: 0 });
    await expect(issueEmployeeCode(tx, "t1", ACM)).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  });
});

describe("resolveCodeFormat", () => {
  it("with nothing published, the defaults apply and a typed code is allowed", async () => {
    const { tx } = counterTx();
    expect(await resolveCodeFormat(tx, "t1", { legalEntityId: "le1", branchId: null, joinedAt: "2026-04-01" })).toEqual({
      format: EMPLOYEE_ID_FORMAT_DEFAULTS,
      fromPolicy: false,
      manualAllowed: true,
    });
  });

  it("with a published format, a typed code is allowed only when the format says so", async () => {
    const version = (config: Record<string, unknown>) => ({
      id: "v1",
      tenantId: "t1",
      policyType: "employee_id_format",
      scopeType: "none",
      scopeId: "",
      version: 1,
      effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
      effectiveTo: null,
      config,
      status: "active",
    });
    const strict = counterTx({ versions: [version(ACM)] });
    expect(await resolveCodeFormat(strict.tx, "t1", { legalEntityId: "le1", branchId: null, joinedAt: "2026-04-01" })).toMatchObject({
      fromPolicy: true,
      manualAllowed: false,
    });

    const open = counterTx({ versions: [version({ ...ACM, allowManualCodes: true })] });
    expect(await resolveCodeFormat(open.tx, "t1", { legalEntityId: "le1", branchId: null, joinedAt: "2026-04-01" })).toMatchObject({
      manualAllowed: true,
    });
  });
});

describe("previewEmployeeCode", () => {
  it("shows the next code without taking it", async () => {
    const { tx, executeRaw } = counterTx({ counter: 41 });
    expect(await previewEmployeeCode(tx, "t1", { legalEntityId: "le1", branchId: null, joinedAt: "2026-04-01" })).toEqual({
      manualAllowed: true,
      nextCode: "EMP-0042",
      fromPolicy: false,
    });
    expect(executeRaw).not.toHaveBeenCalled();
  });
});

// Employee codes from the `employee_id_format` policy (spec 34, EMP-001 [Config]; policy type from spec 33).
//
// The format is resolved for the employee's own legal entity and branch on their joining date — the date the code is
// for, never "now" — so an entity with its own prefix gets its own codes. Numbers come from `EmployeeCodeCounter`, one
// row per series (prefix + separator), taken with UPDATE … RETURNING inside the creating transaction: a second create
// waits on the row lock, so two hires never get the same number, and a create that rolls back gives its number back.
import { randomUUID } from "node:crypto";
import type { EmployeeCodePreview } from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { resolvePolicy } from "../../lib/policy/resolve.js";
import { EMPLOYEE_ID_FORMAT, formatEmployeeId, type EmployeeIdFormat } from "../../lib/policy/types/employee-id-format.js";
import type { TenantTransactionClient } from "../../lib/tenant-scope.js";

export type CodeScope = { legalEntityId: string; branchId: string | null; joinedAt: string };

export type CodeFormat = {
  format: EmployeeIdFormat;
  /** A version was published; with none, the type's defaults apply and typed codes stay allowed. */
  fromPolicy: boolean;
  manualAllowed: boolean;
};

type Client = Pick<TenantTransactionClient, "policyVersion" | "employee" | "$executeRaw" | "$queryRaw">;

/** Gives up after this many clashes in a row: something is filling the series faster than the jump can skip it. */
const MAX_ATTEMPTS = 5;

export const resolveCodeFormat = async (tx: Client, tenantId: string, scope: CodeScope): Promise<CodeFormat> => {
  const resolved = await resolvePolicy(tenantId, EMPLOYEE_ID_FORMAT, { entityId: scope.legalEntityId, branchId: scope.branchId }, scope.joinedAt, tx);
  const format = resolved.config as EmployeeIdFormat;
  const fromPolicy = resolved.source === "version";
  return { format, fromPolicy, manualAllowed: !fromPolicy || format.allowManualCodes === true };
};

/** Codes compare case-insensitively, so the series key does too. */
export const seriesOf = (format: EmployeeIdFormat): string => `${format.prefix}${format.separator}`.toUpperCase();

/**
 * The highest number already used in a series, by any code that is the series' prefix followed by digits only — codes
 * typed by hand, or issued before the format existed. At most nine digits, so the cast cannot overflow.
 */
const highestNumberInSeries = async (tx: Client, tenantId: string, series: string): Promise<number> => {
  const rows = await tx.$queryRaw<{ highest: number | null }[]>`
    SELECT MAX(substring("code" from ${series.length + 1})::int) AS "highest"
    FROM "Employee"
    WHERE "tenantId" = ${tenantId}
      AND upper(left("code", ${series.length})) = ${series}
      AND substring("code" from ${series.length + 1}) ~ '^[0-9]{1,9}$'`;
  return rows[0]?.highest ?? 0;
};

const isCodeTaken = async (tx: Client, code: string): Promise<boolean> =>
  (await tx.employee.findFirst({ where: { code: { equals: code, mode: "insensitive" } }, select: { id: true } })) !== null;

/**
 * Takes the next free code of the format's series. Must run inside the transaction that creates the employee. A
 * number already used by a hand-typed code makes the counter jump past the highest number of the series, so a series
 * shared with old codes costs one extra query once, not one per old code.
 */
export const issueEmployeeCode = async (tx: Client, tenantId: string, format: EmployeeIdFormat): Promise<string> => {
  const series = seriesOf(format);

  // The first code of a series creates its row. Two first codes racing: the second waits for the first to commit and
  // then does nothing, and both go on to the UPDATE below, which serialises them.
  await tx.$executeRaw`
    INSERT INTO "EmployeeCodeCounter" ("id", "tenantId", "series", "lastValue", "updatedAt")
    VALUES (${randomUUID()}, ${tenantId}, ${series}, 0, now())
    ON CONFLICT ("tenantId", "series") DO NOTHING`;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const rows = await tx.$queryRaw<{ lastValue: number }[]>`
      UPDATE "EmployeeCodeCounter"
      SET "lastValue" = GREATEST("lastValue" + 1, ${format.startAt}), "updatedAt" = now()
      WHERE "tenantId" = ${tenantId} AND "series" = ${series}
      RETURNING "lastValue"`;
    const issued = rows[0]?.lastValue;
    if (issued === undefined) break;

    const code = formatEmployeeId(format, issued);
    if (!(await isCodeTaken(tx, code))) return code;

    const highest = await highestNumberInSeries(tx, tenantId, series);
    await tx.$executeRaw`
      UPDATE "EmployeeCodeCounter" SET "lastValue" = GREATEST("lastValue", ${highest}), "updatedAt" = now()
      WHERE "tenantId" = ${tenantId} AND "series" = ${series}`;
  }

  throw new AppError(409, "CONFLICT", "Could not find a free employee code. Try again, or check the employee ID format.");
};

/** The next code the format would issue — read only, nothing is reserved (another hire may take it first). */
export const previewEmployeeCode = async (tx: Client, tenantId: string, scope: CodeScope): Promise<EmployeeCodePreview> => {
  const { format, fromPolicy, manualAllowed } = await resolveCodeFormat(tx, tenantId, scope);
  const rows = await tx.$queryRaw<{ lastValue: number }[]>`
    SELECT "lastValue" FROM "EmployeeCodeCounter" WHERE "tenantId" = ${tenantId} AND "series" = ${seriesOf(format)}`;
  const next = Math.max((rows[0]?.lastValue ?? 0) + 1, format.startAt);
  return { manualAllowed, nextCode: formatEmployeeId(format, next), fromPolicy };
};

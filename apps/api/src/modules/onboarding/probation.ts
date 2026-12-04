// Probation end date (spec 46, W-4 step 6). On day one of a confirmed joining, `Employee.probationEndDate` is set from
// the `probation_period` policy in force on the joining date for the joiner's legal entity / branch — unless HR typed
// a date (`probationEndDateManual`), which is kept. When no company rule applies (only the built-in default, or a
// published rule of length 0), nothing is set and HR is shown an action to type one. A `confirmation` event clears it.
// The confirm/extend decision and reminders (ONB-005, NT-18) are P2 and not built.
import { writeAudit } from "../../lib/audit.js";
import { addDaysToIso, dateOfIso, isoDateOf } from "../../lib/dates.js";
import { resolvePolicy } from "../../lib/policy/resolve.js";
import { PROBATION_PERIOD, type ProbationPeriod } from "../../lib/policy/types/probation-period.js";
import type { TenantTransactionClient } from "../../lib/tenant-scope.js";

type Tx = TenantTransactionClient;

const daysInMonth = (year: number, monthIndex: number): number => new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();

/** `months` calendar months after `isoDate`, the day clamped to the target month's length (31 Jan + 1 month → 28/29 Feb). */
export const addMonthsToIso = (isoDate: string, months: number): string => {
  const [year, month, day] = isoDate.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const clamped = Math.min(day, daysInMonth(target.getUTCFullYear(), target.getUTCMonth()));
  return isoDateOf(new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), clamped)));
};

/** The first day after `months` whole months from `isoDate`; a day the target month lacks rolls to the next month's 1st. */
const firstDayAfterMonths = (isoDate: string, months: number): string => {
  const [year, month, day] = isoDate.split("-").map(Number) as [number, number, number];
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  if (day > daysInMonth(target.getUTCFullYear(), target.getUTCMonth())) {
    return isoDateOf(new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 1)));
  }
  return isoDateOf(new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), day)));
};

/**
 * The last day of probation: the day before the same date `length` months (or days) later. A 6-month probation from
 * 10 Dec 2026 ends on 9 Jun 2027; 1 month from 31 Jan 2027 ends on 28 Feb 2027; 90 days from 1 Jan ends on 31 Mar.
 * Null when the rule sets no automatic date (length 0).
 */
export const probationEndFor = (joiningDate: string, config: ProbationPeriod): string | null => {
  if (config.length === 0) return null;
  const next = config.unit === "months" ? firstDayAfterMonths(joiningDate, config.length) : addDaysToIso(joiningDate, config.length);
  return addDaysToIso(next, -1);
};

export type ProbationOutcome = { probationEndDate: string | null; source: "manual" | "policy" | "none" };

/**
 * The day-one step for one employee, in the caller's transaction. Idempotent: a manual date is never touched, and a
 * policy date that is already right writes nothing.
 */
export const applyProbationOnDayOne = async (
  tx: Tx,
  params: { tenantId: string; employeeId: string; joiningDate: string; actorUserId: string },
): Promise<ProbationOutcome> => {
  const employee = await tx.employee.findUniqueOrThrow({
    where: { id: params.employeeId },
    select: { legalEntityId: true, branchId: true, probationEndDate: true, probationEndDateManual: true },
  });
  const current = employee.probationEndDate ? isoDateOf(employee.probationEndDate) : null;
  if (employee.probationEndDateManual) return { probationEndDate: current, source: "manual" };

  const resolved = await resolvePolicy(
    params.tenantId,
    PROBATION_PERIOD,
    { entityId: employee.legalEntityId, branchId: employee.branchId },
    params.joiningDate,
    tx,
  );
  const end = resolved.source === "version" ? probationEndFor(params.joiningDate, resolved.config as ProbationPeriod) : null;
  if (end === null) return { probationEndDate: current, source: "none" };
  if (end !== current) {
    await tx.employee.update({ where: { id: params.employeeId }, data: { probationEndDate: dateOfIso(end) } });
    await writeAudit(tx, {
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      action: "employee.probation_set",
      recordType: "Employee",
      recordId: params.employeeId,
      diff: {
        probationEndDate: { from: current, to: end },
        policy: { from: null, to: `${PROBATION_PERIOD} v${resolved.version ?? "?"}` },
      },
    });
  }
  return { probationEndDate: end, source: "policy" };
};

/** A `confirmation` event that has taken effect ends probation: the date (typed or calculated) is cleared. */
export const clearProbationOnConfirmation = async (tx: Tx, params: { tenantId: string; employeeId: string; actorUserId: string }): Promise<void> => {
  const employee = await tx.employee.findUnique({
    where: { id: params.employeeId },
    select: { probationEndDate: true, probationEndDateManual: true },
  });
  if (!employee || (employee.probationEndDate === null && !employee.probationEndDateManual)) return;
  await tx.employee.update({ where: { id: params.employeeId }, data: { probationEndDate: null, probationEndDateManual: false } });
  await writeAudit(tx, {
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "employee.probation_cleared",
    recordType: "Employee",
    recordId: params.employeeId,
    diff: { probationEndDate: { from: employee.probationEndDate ? isoDateOf(employee.probationEndDate) : null, to: null } },
  });
};

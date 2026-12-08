// Ending an attendance policy version: what the end date would leave uncovered (spec 50, End Policy impact).
// Read-only. The counts come from the existing resolver run for each active employee, on the day before the stop date
// and on the stop date, with the ending version's own level left out, so the fallback is the policy that would really apply.
// They are estimates from current assignments: future moves, hires and group changes can change them.
import type { PolicyEndImpact, PolicyScopeType } from "@hrms/shared";
import { addDaysToIso, dateOfIso, isoDateOf, todayInTimeZone } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { resolvePolicy, type PolicyScope, type ResolvedPolicy } from "../../lib/policy/resolve.js";
import { ATTENDANCE_PERIOD, ATTENDANCE_RULES, type AttendanceRules } from "../../lib/policy/types/attendance-rules.js";
import { getTenantContext, tenantPrisma } from "../../lib/tenant-scope.js";
import { policyScopeFor } from "../employee-groups/service.js";

type EndableType = typeof ATTENDANCE_RULES | typeof ATTENDANCE_PERIOD;

const tenantIdOf = (): string => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("End-policy impact must run inside a tenant context");
  return tenantId;
};

const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longDate = (iso: string): string => {
  const [year, month, day] = iso.split("-").map(Number) as [number, number, number];
  return `${day} ${LONG_MONTHS[month - 1]} ${year}`;
};

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

/** The scope with its own level and every more specific level removed: what applies once this version has ended. */
const fallbackScope = (level: PolicyScopeType, scope: PolicyScope): PolicyScope | null => {
  if (level === "none") return null; // company-wide: nothing less specific exists, so the type's defaults apply
  if (level === "entity") return {};
  if (level === "branch") return { entityId: scope.entityId ?? null };
  return { entityId: scope.entityId ?? null, branchId: scope.branchId ?? null };
};

type Resolver = (type: EndableType, scope: PolicyScope, date: string) => Promise<ResolvedPolicy>;

/**
 * One request's resolver, memoised on (type, scope, date). The answer depends on nothing else, and most employees share a
 * handful of scopes, so this turns one policy query per employee into one per distinct scope and date.
 */
const memoisedResolver = (): Resolver => {
  const answers = new Map<string, Promise<ResolvedPolicy>>();
  return (type, scope, date) => {
    const key = [type, scope.entityId ?? "", scope.branchId ?? "", scope.groupId ?? "", date].join("|");
    let answer = answers.get(key);
    if (!answer) {
      answer = resolvePolicy(tenantIdOf(), type, scope, date);
      answers.set(key, answer);
    }
    return answer;
  };
};

/** The policy that applies on `date` once `version` has ended: the resolver's answer with that version left out. Null = none. */
const coverageAfter = async (
  resolve: Resolver,
  type: EndableType,
  version: { id: string; scopeType: PolicyScopeType },
  scope: PolicyScope,
  date: string,
): Promise<ResolvedPolicy | null> => {
  const resolved = await resolve(type, scope, date);
  if (resolved.source === "version" && resolved.versionId !== version.id) return resolved;
  const below = fallbackScope(version.scopeType, scope);
  if (!below) return null;
  const fallback = await resolve(type, below, date);
  return fallback.source === "version" ? fallback : null;
};

const scopeLabelOf = async (scopeType: PolicyScopeType, scopeId: string): Promise<string> => {
  if (scopeType === "none") return "Company-wide";
  if (scopeType === "entity") {
    const entity = await tenantPrisma.legalEntity.findUnique({ where: { id: scopeId }, select: { name: true } });
    return `Legal entity ${entity?.name ?? ""}`.trim();
  }
  if (scopeType === "branch") {
    const branch = await tenantPrisma.branch.findUnique({ where: { id: scopeId }, select: { name: true } });
    return `Branch ${branch?.name ?? ""}`.trim();
  }
  const group = await tenantPrisma.employeeGroup.findUnique({ where: { id: scopeId }, select: { name: true } });
  return `Employee group ${group?.name ?? ""}`.trim();
};

/**
 * Impact of ending the latest published version of an attendance type on `effectiveFrom` (the first day it no longer applies).
 * Returns the reasons the date can't be used as `issues` rather than throwing, so the popup can explain them.
 */
export const policyEndImpact = async (versionId: string, effectiveFrom: string): Promise<PolicyEndImpact> => {
  const version = await tenantPrisma.policyVersion.findUnique({ where: { id: versionId } });
  if (!version) throw new AppError(404, "NOT_FOUND", "Policy version not found");
  if (version.policyType !== ATTENDANCE_RULES && version.policyType !== ATTENDANCE_PERIOD) throw new AppError(409, "CONFLICT","End-policy impact is shown for attendance policies only");
  const type = version.policyType as EndableType;
  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: tenantIdOf() }, select: { timezone: true, legacyOwnerEmployeeId: true } });
  const today = todayInTimeZone(tenant?.timezone ?? "UTC");
  const startsOn = isoDateOf(version.effectiveFrom);
  const endsOn = addDaysToIso(effectiveFrom, -1);
  const scopeLabel = await scopeLabelOf(version.scopeType, version.scopeId);

  const issues: string[] = [];
  if (version.status !== "active") issues.push("Only the latest published version can be ended.");
  if (effectiveFrom <= today) issues.push(`Choose a date after today. The next date you can use is ${longDate(addDaysToIso(today, 1))}.`);
  if (effectiveFrom <= startsOn) issues.push(`Choose a date after this version started (${longDate(startsOn)}).`);
  if (issues.length > 0) {
    return { endsOn, scopeLabel, affectedEmployees: null, webAttendanceEmployees: null, uncoveredFrom: null, uncoveredTo: null, warnings: [], issues };
  }

  // The first later version in the same scope, if any, bounds how long the gap lasts.
  const laterRow = await tenantPrisma.policyVersion.findFirst({
    where: { policyType: type, scopeType: version.scopeType, scopeId: version.scopeId, status: { in: ["active", "superseded"] }, effectiveFrom: { gt: dateOfIso(effectiveFrom) } },
    orderBy: { effectiveFrom: "asc" },
    select: { effectiveFrom: true },
  });
  const laterStart = laterRow ? isoDateOf(laterRow.effectiveFrom) : null;
  const scopeEntity: PolicyScope = version.scopeType === "entity" ? { entityId: version.scopeId } : {};

  if (type === ATTENDANCE_PERIOD) {
    // Periods are per legal entity or company-wide: no employee is counted, only whether a period covers the days afterwards.
    const after = await coverageAfter(memoisedResolver(), type, { id: version.id, scopeType: version.scopeType }, scopeEntity, effectiveFrom);
    const uncovered = after === null;
    return {
      endsOn,
      scopeLabel,
      affectedEmployees: null,
      webAttendanceEmployees: null,
      uncoveredFrom: uncovered ? effectiveFrom : null,
      uncoveredTo: uncovered && laterStart ? addDaysToIso(laterStart, -1) : null,
      warnings: uncovered
        ? [
            `No attendance period applies from ${longDate(effectiveFrom)} for ${scopeLabel.toLowerCase()}${laterStart ? ` until ${longDate(addDaysToIso(laterStart, -1))}` : ""}. Attendance dates in that time cannot be placed in a period until one is published.`,
            "Clock In and Clock Out are not disabled by this change.",
          ]
        : ["Another attendance period applies after this one ends, so no period gap is expected."],
      issues: [],
    };
  }

  // Attendance rules: count the employees who had this policy on the day before the stop date and lose coverage (or web punch).
  const employees = await tenantPrisma.employee.findMany({
    where: { status: "active", ...(tenant?.legacyOwnerEmployeeId ? { id: { not: tenant.legacyOwnerEmployeeId } } : {}) },
    select: { id: true },
  });
  let affected = 0;
  let webLoss = 0;
  const resolve = memoisedResolver();
  for (const employee of employees) {
    const scopeOnEnd = await policyScopeFor(employee.id, endsOn);
    const onEnd = await resolve(ATTENDANCE_RULES, scopeOnEnd, endsOn);
    if (onEnd.source !== "version" || onEnd.versionId !== version.id) continue;
    const scopeOnStop = await policyScopeFor(employee.id, effectiveFrom);
    const after = await coverageAfter(resolve, ATTENDANCE_RULES, { id: version.id, scopeType: version.scopeType }, scopeOnStop, effectiveFrom);
    const webBefore = (onEnd.config as AttendanceRules).webPunchEnabled;
    const webAfter = after ? (after.config as AttendanceRules).webPunchEnabled : false;
    if (after === null) affected += 1;
    if (webBefore && !webAfter) webLoss += 1;
  }

  const uncovered = affected > 0;
  const warnings: string[] = [];
  warnings.push(
    affected > 0
      ? `About ${affected} ${plural(affected, "employee", "employees")} may have no attendance policy from ${longDate(effectiveFrom)}. They will see "Attendance is not configured yet. Please contact HR." (estimate based on current assignments)`
      : `No employee is expected to lose attendance coverage (estimate based on current assignments).`,
  );
  if (webLoss > 0) {
    warnings.push(`About ${webLoss} ${plural(webLoss, "employee", "employees")} may lose web attendance (Clock In / Clock Out) from ${longDate(effectiveFrom)} (estimate based on current assignments).`);
  }
  return {
    endsOn,
    scopeLabel,
    affectedEmployees: affected,
    webAttendanceEmployees: webLoss,
    uncoveredFrom: uncovered ? effectiveFrom : null,
    uncoveredTo: uncovered && laterStart ? addDaysToIso(laterStart, -1) : null,
    warnings,
    issues: [],
  };
};

import type { AttendancePeriodRange } from "@hrms/shared";
import { attendancePeriodOnTimeline } from "@hrms/shared";
import { AppError } from "../../lib/errors.js";
import { getTenantContext, tenantPrisma, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { resolvePolicy, type ResolvedPolicy } from "../../lib/policy/resolve.js";
import { ATTENDANCE_PERIOD, ATTENDANCE_RULES, type AttendancePeriodPolicy, type AttendanceRules } from "../../lib/policy/types/attendance-rules.js";
import { attendancePeriodTimeline } from "../settings/attendance-cycle-preview.js";
import { policyScopeFor } from "../employee-groups/service.js";
import { isConfiguredWeeklyOff, type AttendanceRulesForDay, type AttendanceSchedule } from "./evaluate-day.js";

type ScopeDb = Pick<TenantTransactionClient, "employee" | "employeeGroupMembership" | "employmentEvent" | "policyVersion" | "legalEntity" | "branch" | "employeeGroup">;
type PolicyDb = Pick<TenantTransactionClient, "policyVersion" | "legalEntity" | "branch" | "employeeGroup">;

const missingPolicy = (label: string, date: string): AppError =>
  new AppError(409, "POLICY_NOT_CONFIGURED", `No published ${label} policy applies on ${date}. Publish a policy version before evaluating attendance.`);

const scopeName = async (db: ScopeDb | PolicyDb, policy: ResolvedPolicy): Promise<string> => {
  if (policy.scopeType === "none" || policy.scopeType === null) return "Company";
  if (policy.scopeType === "entity") {
    const entity = await db.legalEntity.findUnique({ where: { id: policy.scopeId! }, select: { name: true } });
    return `Entity ${entity?.name ?? policy.scopeId}`;
  }
  if (policy.scopeType === "branch") {
    const branch = await db.branch.findUnique({ where: { id: policy.scopeId! }, select: { name: true } });
    return `Branch ${branch?.name ?? policy.scopeId}`;
  }
  const group = await db.employeeGroup.findUnique({ where: { id: policy.scopeId! }, select: { name: true } });
  return `Employee Group ${group?.name ?? policy.scopeId}`;
};

const tenantIdFromContext = (): string => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("Attendance policy resolution must run inside a tenant context");
  return tenantId;
};

/** Resolve required attendance rules for the employee's effective placement and group on the attendance date. */
export const attendanceRulesFor = async (
  employeeId: string,
  date: string,
  db: ScopeDb = tenantPrisma,
): Promise<AttendanceRulesForDay> => {
  const tenantId = tenantIdFromContext();
  const scope = await policyScopeFor(employeeId, date, db);
  const policy = await resolvePolicy(tenantId, ATTENDANCE_RULES, scope, date, db);
  if (policy.source !== "version") throw missingPolicy("attendance rules", date);
  const config = policy.config as AttendanceRules;
  return {
    config,
    policyName: config.policyName,
    version: policy.version,
    versionId: policy.versionId,
    scope: await scopeName(db, policy),
  };
};

/** Resolve an attendance period for a date; no period-lock operation is performed here. */
export const attendancePeriodFor = async (
  date: string,
  legalEntityId: string | null,
  db: PolicyDb = tenantPrisma,
): Promise<AttendancePeriodRange & { policyName: string; version: number; scope: string }> => {
  const policy = await resolvePolicy(tenantIdFromContext(), ATTENDANCE_PERIOD, { entityId: legalEntityId }, date, db);
  if (policy.source !== "version") throw missingPolicy("attendance period", date);
  // The version in force sets the cycle; the timeline of its own scope supplies the next version, so the period never runs past it.
  const timeline = await attendancePeriodTimeline(db, { scopeType: policy.scopeType!, scopeId: policy.scopeId ?? "" }, null);
  const range = attendancePeriodOnTimeline(date, timeline);
  if (!range) throw missingPolicy("attendance period", date);
  return { ...range, policyName: (policy.config as AttendancePeriodPolicy).policyName, version: policy.version!, scope: await scopeName(tenantPrisma, policy) };
};

/** A roster override wins over configured weekdays; without a published policy the answer is explicitly unknown. */
export const weeklyOffForSchedule = async (
  employeeId: string,
  schedule: AttendanceSchedule & { source?: string | null },
  db: ScopeDb = tenantPrisma,
): Promise<{ isWeeklyOff: boolean | null; source: "policy" | "roster" | "not_configured"; version: number | null }> => {
  if (schedule.status === "off") return { isWeeklyOff: true, source: "roster", version: null };
  if (schedule.source === "override") return { isWeeklyOff: false, source: "roster", version: null };
  try {
    const rules = await attendanceRulesFor(employeeId, schedule.date, db);
    return { isWeeklyOff: isConfiguredWeeklyOff(schedule.date, rules.config), source: "policy", version: rules.version };
  } catch (error) {
    if (error instanceof AppError && error.code === "POLICY_NOT_CONFIGURED") return { isWeeklyOff: null, source: "not_configured", version: null };
    throw error;
  }
};

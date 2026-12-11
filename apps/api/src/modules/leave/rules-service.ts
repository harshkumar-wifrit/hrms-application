import { AppError } from "../../lib/errors.js";
import { dateOfIso, daysBetweenIso, isoDateOf } from "../../lib/dates.js";
import { getTenantContext, tenantPrisma, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { resolvePolicy, type ResolvedPolicy } from "../../lib/policy/resolve.js";
import { LEAVE_RULES, type LeaveRulesConfig } from "../../lib/policy/types/leave-rules.js";
import { policyScopeFor } from "../employee-groups/service.js";
import { probationStatusOn } from "../onboarding/probation.js";

const configurationRequired = (onDate: string, detail: string) =>
  new AppError(409, "POLICY_NOT_CONFIGURED", `${detail} on ${onDate}. Publish a leave rules policy before using leave.`);

const tenantId = () => {
  const id = getTenantContext()?.tenantId;
  if (!id) throw new Error("Leave rules require a tenant context");
  return id;
};

export const leaveRulesFor = async (employeeId: string, leaveTypeId: string, onDate: string, db: TenantTransactionClient = tenantPrisma) => {
  const id = tenantId();
  const day = dateOfIso(onDate);
  if (Number.isNaN(day.getTime()) || isoDateOf(day) !== onDate) throw new AppError(400, "VALIDATION_ERROR", "Choose a valid date", "onDate");
  // Sequential: `db` may be one transaction connection (pg refuses overlapping queries on a client).
  const employee = await db.employee.findUnique({ where: { id: employeeId }, select: { id: true, tenantId: true } });
  const leaveType = await db.leaveType.findUnique({ where: { id: leaveTypeId }, select: { id: true, tenantId: true, name: true, unit: true, status: true } });
  if (!employee || employee.tenantId !== id) throw new AppError(404, "NOT_FOUND", "Employee not found");
  if (!leaveType || leaveType.tenantId !== id) throw new AppError(404, "NOT_FOUND", "Leave type not found");
  const placement = await policyScopeFor(employeeId, onDate, db);
  const policy = await resolvePolicy(id, LEAVE_RULES, placement, onDate, db);
  if (policy.source !== "version") throw configurationRequired(onDate, "No leave rules policy applies");
  const rule = (policy.config as LeaveRulesConfig).rules.find((entry) => entry.leaveTypeId === leaveTypeId);
  if (!rule) throw configurationRequired(onDate, `No rule for ${leaveType.name} applies`);
  const entity = await db.legalEntity.findUnique({ where: { id: placement.entityId }, select: { fiscalYearStartMonth: true } });
  if (!entity) throw configurationRequired(onDate, "The applicable legal entity is missing");
  return { rule, leaveType, policy: policy as ResolvedPolicy<LeaveRulesConfig>, leaveYearStartMonth: rule.leaveYearStartMonth ?? entity.fiscalYearStartMonth };
};

const scopeLabel = async (policy: ResolvedPolicy, db: TenantTransactionClient = tenantPrisma): Promise<string> => {
  if (policy.scopeType === "none") return "company-wide";
  if (policy.scopeType === "entity") {
    const row = await db.legalEntity.findUnique({ where: { id: policy.scopeId! }, select: { name: true } });
    return `entity ${row?.name ?? ""}`.trim();
  }
  if (policy.scopeType === "branch") {
    const row = await db.branch.findUnique({ where: { id: policy.scopeId! }, select: { name: true } });
    return `branch ${row?.name ?? ""}`.trim();
  }
  const row = await db.employeeGroup.findUnique({ where: { id: policy.scopeId! }, select: { name: true } });
  return `group ${row?.name ?? ""}`.trim();
};

export const checkEligibility = async (employeeId: string, leaveTypeId: string, onDate: string, db: TenantTransactionClient = tenantPrisma) => {
  const { rule, leaveType, policy, leaveYearStartMonth } = await leaveRulesFor(employeeId, leaveTypeId, onDate, db);
  const employee = await db.employee.findUnique({ where: { id: employeeId }, select: { gender: true, joinedAt: true } });
  if (!employee) throw new AppError(404, "NOT_FOUND", "Employee not found");
  // G-08: probation on `onDate` is reconstructed from the dated records (spell, confirmation, recorded end dates), so a
  // confirmation clearing today's `probationEndDate` does not erase an earlier date's probation. Only a recorded end date
  // that has not passed counts as probation here; `scheduled_end_passed` and `end_unknown` stay "not on probation", as
  // before, until G-08 decides whether probation ends on its date or only by a confirmation.
  const probation = await probationStatusOn(db, employeeId, onDate);
  const joined = probation.spellStart ?? isoDateOf(employee.joinedAt);
  const onProbation = probation.status === "on_probation";
  const failures: string[] = [];
  if (leaveType.status !== "active") failures.push("leave type is inactive");
  if (rule.eligibility.genders !== null && (!employee.gender || !rule.eligibility.genders.some((gender) => gender === employee.gender))) {
    const labels = rule.eligibility.genders.map((gender) => gender.replaceAll("_", " ")).join(", ");
    failures.push(`eligible genders: ${labels}`);
  }
  if (daysBetweenIso(joined, onDate) < rule.eligibility.minimumTenureDays) failures.push(`minimum employment tenure: ${rule.eligibility.minimumTenureDays} days`);
  if (onProbation && rule.eligibility.probation === "not_allowed") failures.push("not available during probation");
  const scope = await scopeLabel(policy, db);
  return {
    eligible: failures.length === 0,
    reasons: failures.map((failure) => `${leaveType.name}: ${failure} — Leave rules v${policy.version}, ${scope}`),
    policyVersionId: policy.versionId,
    policyVersion: policy.version,
    scopeType: policy.scopeType,
    scopeId: policy.scopeId,
    leaveYearStartMonth,
    probationCap: onProbation && rule.eligibility.probation === "capped" ? rule.eligibility.probationCap : null,
    onProbation,
    probationStatus: probation.status,
  };
};

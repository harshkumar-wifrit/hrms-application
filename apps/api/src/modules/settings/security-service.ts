// The tenant's sign-in security policy (spec 31): how long five failed sign-ins lock an account, and how long a
// session may sit idle (PLT-002, PLT-003), and — added by spec 38 — the longest a delegation of approvals may run
// (PRD §7 rule 4). Edited in Settings → Security by `settings:manage`; read by the auth service when it locks an account
// and when it rotates a refresh token, and by the delegation service when one is made.
import type { SecurityPolicy } from "@hrms/shared";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";

type SecurityContext = { tenantId: string; actorUserId: string };

const POLICY_FIELDS = ["lockoutMinutes", "idleTimeoutMinutes", "maxDelegationDays"] as const;

const POLICY_SELECT = { lockoutMinutes: true, idleTimeoutMinutes: true, maxDelegationDays: true } as const;

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Company not found");

/** Changed fields only, as `{ from, to }` pairs — nothing when the form was saved untouched. */
export const diffSecurityPolicy = (current: SecurityPolicy, next: SecurityPolicy): AuditDiff => {
  const diff: AuditDiff = {};
  for (const field of POLICY_FIELDS) {
    if (current[field] !== next[field]) diff[field] = { from: current[field], to: next[field] };
  }
  return diff;
};

// Like the company row, the tenant is addressed by the tenantId withTenant took from the verified token.
export const getSecurityPolicy = async (tenantId: string): Promise<SecurityPolicy> => {
  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: tenantId }, select: POLICY_SELECT });
  if (!tenant) throw notFound();
  return tenant;
};

export const updateSecurityPolicy = async (input: SecurityPolicy, ctx: SecurityContext): Promise<SecurityPolicy> =>
  tenantTransaction(async (tx) => {
    const current = await tx.tenant.findUnique({ where: { id: ctx.tenantId }, select: POLICY_SELECT });
    if (!current) throw notFound();

    const diff = diffSecurityPolicy(current, input);
    // Nothing changed: no write, no audit row.
    if (Object.keys(diff).length === 0) return current;

    const updated = await tx.tenant.update({
      where: { id: ctx.tenantId },
      data: { lockoutMinutes: input.lockoutMinutes, idleTimeoutMinutes: input.idleTimeoutMinutes, maxDelegationDays: input.maxDelegationDays },
      select: POLICY_SELECT,
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "company.security_policy_update",
      recordType: "Tenant",
      recordId: ctx.tenantId,
      diff,
    });
    return updated;
  });

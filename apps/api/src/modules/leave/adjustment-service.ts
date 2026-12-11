import { z } from "zod";
import { Prisma } from "../../generated/prisma/client.js";
import type { Access } from "../../lib/access/rbac.js";
import { canReachEmployee } from "../../lib/access/scope.js";
import { writeAudit } from "../../lib/audit.js";
import { todayInTimeZone } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import { breaksOverdraftLimit, ledgerBalanceOf, lockLeaveBalance, postLeaveLedger } from "./ledger-service.js";
import { leaveRulesFor } from "./rules-service.js";

export const adjustmentInput = z.strictObject({
  employeeId: z.string().min(1),
  leaveTypeId: z.string().min(1),
  direction: z.enum(["credit", "debit"]),
  quantity: z.string().regex(/^(?:0|[1-9]\d{0,4})(?:\.\d{1,2})?$/, "Enter a quantity with at most two decimals and five whole digits").refine((value) => !/^0(?:\.0{1,2})?$/.test(value), "Enter a nonzero quantity"),
  reason: z.string().trim().min(1).max(2000),
  idempotencyKey: z.string().min(1).max(200),
});

export const OWN_LEAVE_MESSAGE = "You cannot adjust your own leave balance. Another HR user must make this change.";

export const adjustLeave = async (input: z.infer<typeof adjustmentInput>, access: Access, actorUserId: string) => {
  const tenant = await tenantPrisma.tenant.findFirst({ select: { id: true, timezone: true } });
  if (!tenant) throw new Error("Tenant context is missing");
  const today = todayInTimeZone(tenant.timezone);
  const quantity = new Prisma.Decimal(input.quantity);
  const amount = input.direction === "debit" ? quantity.negated() : quantity;
  try { return await tenantTransaction(async (tx) => {
    if (!await canReachEmployee(tx, access, "leave:adjust", input.employeeId))
      throw new AppError(404, "NOT_FOUND", "Employee not found");
    // PRD §8 segregation of duties: nobody changes their own leave. Another HR user must post the adjustment.
    if (access.employeeId === input.employeeId) throw new AppError(403, "FORBIDDEN", OWN_LEAVE_MESSAGE);
    await lockLeaveBalance(tx, input.employeeId, input.leaveTypeId);
    const existing = await tx.leaveLedgerEntry.findUnique({ where: { tenantId_idempotencyKey: { tenantId: tenant.id, idempotencyKey: input.idempotencyKey } } });
    if (existing) {
      if (existing.employeeId !== input.employeeId || existing.leaveTypeId !== input.leaveTypeId || existing.kind !== "adjustment"
        || !existing.amount.equals(amount) || existing.reason !== input.reason || existing.createdBy !== actorUserId
        || existing.sourceType !== "manual_adjustment" || existing.sourceId !== input.idempotencyKey)
        throw new AppError(409, "CONFLICT", "Idempotency key belongs to another transaction", "idempotencyKey");
      return { entry: existing, created: false };
    }
    const policy = await leaveRulesFor(input.employeeId, input.leaveTypeId, today, tx);
    if (policy.leaveType.status !== "active") throw new AppError(409, "CONFLICT", "Inactive leave types cannot receive new adjustments");
    const before = await ledgerBalanceOf(tx, input.employeeId, input.leaveTypeId, today);
    const after = before.plus(amount);
    if (await breaksOverdraftLimit(tx, input.employeeId, input.leaveTypeId, today, amount, policy.rule))
      throw new AppError(409, "CONFLICT", "This debit exceeds the allowed leave overdraft", "quantity");
    const { entry } = await postLeaveLedger(tx, {
      employeeId: input.employeeId, leaveTypeId: input.leaveTypeId, effectiveDate: today,
      amount: amount.toFixed(2), kind: "adjustment", reason: input.reason,
      sourceType: "manual_adjustment", sourceId: input.idempotencyKey,
      idempotencyKey: input.idempotencyKey, policyVersionId: policy.policy.versionId,
      createdBy: actorUserId,
    });
    await writeAudit(tx, {
      tenantId: tenant.id, actorUserId, action: "leave.adjust", recordType: "LeaveLedgerEntry", recordId: entry.id,
      reason: input.reason,
      diff: {
        employeeId: { from: input.employeeId, to: input.employeeId },
        leaveTypeId: { from: input.leaveTypeId, to: input.leaveTypeId },
        direction: { from: null, to: input.direction },
        amount: { from: null, to: amount.toFixed(2) },
        balance: { from: before.toFixed(2), to: after.toFixed(2) },
      },
    });
    return { entry, created: true, balanceBefore: before.toFixed(2), balanceAfter: after.toFixed(2) };
  }); } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      throw new AppError(409, "CONFLICT", "Idempotency key belongs to another transaction", "idempotencyKey");
    throw error;
  }
};

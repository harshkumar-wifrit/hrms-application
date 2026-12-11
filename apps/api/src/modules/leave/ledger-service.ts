import { Prisma, type LeaveLedgerKind } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { addDaysToIso, dateOfIso, isoDateOf } from "../../lib/dates.js";
import { getTenantContext, tenantPrisma, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { LEAVE_RULES, type LeaveRulesConfig } from "../../lib/policy/types/leave-rules.js";
import { checkEligibility, leaveRulesFor } from "./rules-service.js";

type Tx = TenantTransactionClient;
type PostInput = {
  employeeId: string;
  leaveTypeId: string;
  effectiveDate: string;
  amount: string;
  kind: LeaveLedgerKind;
  reason: string;
  sourceType: string;
  sourceId: string;
  idempotencyKey: string;
  policyVersionId?: string | null;
  createdBy: string;
};

const tenantId = () => {
  const id = getTenantContext()?.tenantId;
  if (!id) throw new Error("Leave ledger requires tenant context");
  return id;
};

const quantity = (raw: string) => {
  if (!/^-?(?:0|[1-9]\d{0,4})(?:\.\d{1,2})?$/.test(raw))
    throw new AppError(400, "VALIDATION_ERROR", "Use a nonzero quantity with at most two decimals and five whole digits", "amount");
  const value = new Prisma.Decimal(raw);
  if (value.isZero()) throw new AppError(400, "VALIDATION_ERROR", "Quantity must not be zero", "amount");
  return value;
};

export const leaveYearOf = (date: string, startMonth: number) => {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return month < startMonth ? year - 1 : year;
};

/** Shared lock for every future balance mutation and reservation. Take it before reading balance. */
export const lockLeaveBalance = async (tx: Tx, employeeId: string, leaveTypeId: string) => {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`leave:${tenantId()}:${employeeId}:${leaveTypeId}`}, 0))::text`;
};

/** How far a balance may go below zero under the applicable rule (zero when the policy permits no overdraft). */
export const overdraftLimitOf = (rule: LeaveRulesConfig["rules"][number]) =>
  rule.balance.overdraftAllowed ? new Prisma.Decimal(rule.balance.maximumOverdraft) : new Prisma.Decimal(0);

export const ledgerBalanceOf = async (tx: Tx, employeeId: string, leaveTypeId: string, asOf: string) => {
  const total = await tx.leaveLedgerEntry.aggregate({
    where: { employeeId, leaveTypeId, effectiveDate: { lte: dateOfIso(asOf) } },
    _sum: { amount: true },
  });
  return total._sum.amount ?? new Prisma.Decimal(0);
};

/**
 * The dates after `fromDate` on which the rule that applies to this employee and leave type can change: a leave rules
 * version starting or ending, a placement event (entity, branch, department, manager, status) or a group membership
 * starting or ending. Between two of these dates and two ledger entries, both the balance and the allowance are constant.
 */
const ruleBoundariesAfter = async (tx: Tx, employeeId: string, fromDate: string): Promise<string[]> => {
  const after = dateOfIso(fromDate);
  // One query at a time: these may run on one transaction connection.
  const versions = await tx.policyVersion.findMany({
    where: { policyType: LEAVE_RULES, status: { in: ["active", "superseded"] }, OR: [{ effectiveFrom: { gt: after } }, { effectiveTo: { gte: after } }] },
    select: { effectiveFrom: true, effectiveTo: true },
  });
  const events = await tx.employmentEvent.findMany({ where: { employeeId, effectiveDate: { gt: after } }, select: { effectiveDate: true } });
  const memberships = await tx.employeeGroupMembership.findMany({
    where: { employeeId, cancelledAt: null, OR: [{ effectiveFrom: { gt: after } }, { effectiveTo: { gte: after } }] },
    select: { effectiveFrom: true, effectiveTo: true },
  });
  const dates = new Set<string>();
  for (const row of [...versions, ...memberships]) {
    dates.add(isoDateOf(row.effectiveFrom));
    if (row.effectiveTo) dates.add(addDaysToIso(isoDateOf(row.effectiveTo), 1));
  }
  for (const row of events) dates.add(isoDateOf(row.effectiveDate));
  return [...dates].filter((date) => date > fromDate).sort();
};

/** The overdraft allowance in force on `onDate`. No applicable policy or rule grants none (Spec 57: missing configuration grants no benefit). */
const overdraftLimitOn = async (tx: Tx, employeeId: string, leaveTypeId: string, onDate: string) => {
  try {
    return overdraftLimitOf((await leaveRulesFor(employeeId, leaveTypeId, onDate, tx)).rule);
  } catch (error) {
    if (error instanceof AppError && error.code === "POLICY_NOT_CONFIGURED") return new Prisma.Decimal(0);
    throw error;
  }
};

/**
 * §6.7 "balance cannot go negative unless the policy permits a defined overdraft": true when posting `amount` on
 * `effectiveDate` would take that day's or any later balance past the allowance in force on that later day. A posting
 * changes every balance from its date onwards, so each one is checked against the rule that applies then (a later,
 * stricter policy version, a transfer to another entity's policy), not only against the rule of the posting date.
 * `rule` is the rule already resolved for `effectiveDate`. A credit never breaks the rule, even on a balance that is
 * already below it. The caller must hold `lockLeaveBalance`.
 */
export const breaksOverdraftLimit = async (tx: Tx, employeeId: string, leaveTypeId: string, effectiveDate: string,
  amount: Prisma.Decimal | string, rule: LeaveRulesConfig["rules"][number]) => {
  const change = new Prisma.Decimal(amount);
  if (!change.isNegative()) return false;
  const start = (await ledgerBalanceOf(tx, employeeId, leaveTypeId, effectiveDate)).plus(change);
  if (start.lt(overdraftLimitOf(rule).negated())) return true;
  const later = await tx.leaveLedgerEntry.groupBy({
    by: ["effectiveDate"],
    where: { employeeId, leaveTypeId, effectiveDate: { gt: dateOfIso(effectiveDate) } },
    _sum: { amount: true },
    orderBy: { effectiveDate: "asc" },
  });
  const movements = new Map(later.map((day) => [isoDateOf(day.effectiveDate), day._sum.amount ?? new Prisma.Decimal(0)]));
  const checkpoints = [...new Set([...movements.keys(), ...await ruleBoundariesAfter(tx, employeeId, effectiveDate)])].sort();
  let running = start;
  for (const date of checkpoints) {
    running = running.plus(movements.get(date) ?? 0);
    // A non-negative balance passes under any allowance, so a rule is resolved only where the balance is below zero.
    if (running.isNegative() && running.lt((await overdraftLimitOn(tx, employeeId, leaveTypeId, date)).negated())) return true;
  }
  return false;
};

/**
 * Spec 58 opening balances: one opening entry per employee and leave type. An `opening` entry already posted for the
 * pair (by any batch other than `exceptBatchId`, whose own rows are its idempotent replay) is returned, most recent
 * first, so the import can refuse another one: a later correction is an audited adjustment, never a second opening.
 * Read it under `lockLeaveBalance` when the answer decides a posting, so a concurrent batch cannot slip in.
 */
export const existingOpeningBalances = async (db: Tx, employeeId: string, leaveTypeId: string, exceptBatchId?: string) =>
  db.leaveLedgerEntry.findMany({
    where: { employeeId, leaveTypeId, kind: "opening", ...(exceptBatchId ? { NOT: { sourceType: "import_batch", sourceId: exceptBatchId } } : {}) },
    orderBy: [{ effectiveDate: "desc" }, { createdAt: "desc" }],
    select: { id: true, effectiveDate: true, sourceType: true, sourceId: true },
  });

export const balanceOf = async (employeeId: string, leaveTypeId: string, asOf: string) => {
  const day = dateOfIso(asOf);
  if (Number.isNaN(day.getTime()) || isoDateOf(day) !== asOf) throw new AppError(400, "VALIDATION_ERROR", "Choose a valid date", "asOf");
  const leaveType = await tenantPrisma.leaveType.findUnique({ where: { id: leaveTypeId }, select: { id: true, unit: true, status: true } });
  if (!leaveType) throw new AppError(404, "NOT_FOUND", "Leave type not found");
  // No applicable policy leaves the ledger balance visible, with availability and overdraft shown as unavailable.
  const configured = await leaveRulesFor(employeeId, leaveTypeId, asOf).catch((error: unknown) => {
    if (error instanceof AppError && error.code === "POLICY_NOT_CONFIGURED") return null;
    throw error;
  });
  const rows = await tenantPrisma.leaveLedgerEntry.groupBy({
    by: ["kind"],
    where: { employeeId, leaveTypeId, effectiveDate: { lte: day } },
    _sum: { amount: true },
  });
  const sum = (kinds: LeaveLedgerKind[]) => rows.reduce((total, row) => kinds.includes(row.kind) ? total.plus(row._sum.amount ?? 0) : total, new Prisma.Decimal(0));
  const balance = rows.reduce((total, row) => total.plus(row._sum.amount ?? 0), new Prisma.Decimal(0));
  const overdraft = configured ? overdraftLimitOf(configured.rule) : null;
  const eligibility = configured ? await checkEligibility(employeeId, leaveTypeId, asOf) : null;
  const usabilityNotice = eligibility?.onProbation && configured?.rule.accrual.probation === "accrue_unusable"
    ? "Accrued leave may be unusable during probation; spendable availability is determined when applications are implemented."
    : eligibility && !eligibility.eligible ? "This leave type is not currently eligible for use under the applicable policy." : null;
  // Pending reservations and expiry schedules are supplied by Specs 60 and 59 respectively.
  const reserved = new Prisma.Decimal(0);
  const available = overdraft ? balance.minus(reserved).plus(overdraft).toFixed(2) : null;
  const probationCap = eligibility?.probationCap === null || eligibility?.probationCap === undefined ? null : new Prisma.Decimal(eligibility.probationCap);
  const spendableAvailable = usabilityNotice || available === null ? null
    : probationCap ? Prisma.Decimal.min(new Prisma.Decimal(available), probationCap).toFixed(2) : available;
  return {
    employeeId, leaveTypeId, unit: leaveType.unit, asOf,
    leaveYear: configured ? leaveYearOf(asOf, configured.leaveYearStartMonth) : null,
    opening: sum(["opening"]).toFixed(2),
    credited: sum(["accrual", "grant", "carry_forward"]).toFixed(2),
    taken: sum(["debit", "expiry", "lapse", "encashment_due"]).toFixed(2),
    adjusted: sum(["adjustment", "policy_adjustment", "reversal"]).toFixed(2),
    reserved: reserved.toFixed(2), balance: balance.toFixed(2),
    overdraftAllowance: overdraft?.toFixed(2) ?? null,
    available,
    spendableAvailable,
    expiring: null,
    usabilityNotice,
  };
};

/** Caller owns the transaction and must perform its business authorization before invoking this service. */
export const postLeaveLedger = async (tx: Tx, input: PostInput) => {
  const id = tenantId();
  const amount = quantity(input.amount);
  const day = dateOfIso(input.effectiveDate);
  if (Number.isNaN(day.getTime()) || isoDateOf(day) !== input.effectiveDate) throw new AppError(400, "VALIDATION_ERROR", "Choose a valid date", "effectiveDate");
  if (!input.reason.trim() || !input.sourceType.trim() || !input.sourceId.trim() || !input.idempotencyKey.trim() || !input.createdBy.trim())
    throw new AppError(400, "VALIDATION_ERROR", "Reason and transaction references are required");
  // Sequential: `tx` is one connection, and pg refuses overlapping queries on a client (deprecated, removed in pg 9).
  const employee = await tx.employee.findUnique({ where: { id: input.employeeId }, select: { id: true } });
  const leaveType = await tx.leaveType.findUnique({ where: { id: input.leaveTypeId }, select: { id: true } });
  const policy = input.policyVersionId ? await tx.policyVersion.findUnique({ where: { id: input.policyVersionId }, select: { id: true, policyType: true } }) : null;
  if (!employee || !leaveType || (input.policyVersionId && (!policy || policy.policyType !== "leave_rules")))
    throw new AppError(404, "NOT_FOUND", "Leave transaction reference not found");
  await lockLeaveBalance(tx, input.employeeId, input.leaveTypeId);
  const existing = await tx.leaveLedgerEntry.findUnique({ where: { tenantId_idempotencyKey: { tenantId: id, idempotencyKey: input.idempotencyKey } } });
  if (existing) {
    if (existing.employeeId !== input.employeeId || existing.leaveTypeId !== input.leaveTypeId || existing.effectiveDate.getTime() !== day.getTime()
      || !existing.amount.equals(amount) || existing.kind !== input.kind || existing.reason !== input.reason.trim()
      || existing.sourceType !== input.sourceType || existing.sourceId !== input.sourceId || existing.policyVersionId !== (input.policyVersionId ?? null)
      || existing.createdBy !== input.createdBy)
      throw new AppError(409, "CONFLICT", "Idempotency key belongs to another transaction", "idempotencyKey");
    return { entry: existing, created: false };
  }
  if (input.kind === "reversal") {
    if (input.sourceType !== "leave_ledger_entry") throw new AppError(400, "VALIDATION_ERROR", "A reversal must reference a ledger entry", "sourceType");
    const original = await tx.leaveLedgerEntry.findUnique({ where: { id: input.sourceId } });
    if (!original || original.kind === "reversal" || original.employeeId !== input.employeeId || original.leaveTypeId !== input.leaveTypeId)
      throw new AppError(404, "NOT_FOUND", "Original leave entry not found");
    if (!amount.equals(original.amount.negated())) throw new AppError(409, "CONFLICT", "A reversal must negate the complete original amount");
    if (await tx.leaveLedgerEntry.findFirst({ where: { kind: "reversal", sourceType: "leave_ledger_entry", sourceId: original.id } }))
      throw new AppError(409, "CONFLICT", "This entry has already been reversed");
  }
  const { leaveYearStartMonth } = await leaveRulesFor(input.employeeId, input.leaveTypeId, input.effectiveDate, tx);
  const leaveYear = leaveYearOf(input.effectiveDate, leaveYearStartMonth);
  const entry = await tx.leaveLedgerEntry.create({ data: {
    tenantId: id, employeeId: input.employeeId, leaveTypeId: input.leaveTypeId,
    effectiveDate: day, leaveYear, amount, kind: input.kind, reason: input.reason.trim(),
    sourceType: input.sourceType, sourceId: input.sourceId, idempotencyKey: input.idempotencyKey,
    policyVersionId: input.policyVersionId ?? null, createdBy: input.createdBy,
  } });
  return { entry, created: true };
};

/** Internal full reversal; the business caller must authorize the original employee before invoking it. */
export const reverseLeaveLedger = async (
  tx: Tx,
  originalId: string,
  input: { effectiveDate: string; reason: string; idempotencyKey: string; createdBy: string },
  authorize: (employeeId: string) => Promise<void>,
) => {
  const original = await tx.leaveLedgerEntry.findUnique({ where: { id: originalId } });
  if (!original) throw new AppError(404, "NOT_FOUND", "Leave ledger entry not found");
  await authorize(original.employeeId);
  if (original.kind === "reversal") throw new AppError(409, "CONFLICT", "A reversal cannot be reversed");
  if (input.effectiveDate < isoDateOf(original.effectiveDate))
    throw new AppError(400, "VALIDATION_ERROR", "A reversal cannot take effect before its original entry", "effectiveDate");
  await lockLeaveBalance(tx, original.employeeId, original.leaveTypeId);
  const previous = await tx.leaveLedgerEntry.findFirst({ where: { kind: "reversal", sourceType: "leave_ledger_entry", sourceId: original.id } });
  if (previous) {
    if (previous.idempotencyKey === input.idempotencyKey && previous.effectiveDate.getTime() === dateOfIso(input.effectiveDate).getTime()
      && previous.reason === input.reason.trim() && previous.createdBy === input.createdBy) return { entry: previous, created: false };
    throw new AppError(409, "CONFLICT", "This entry has already been reversed");
  }
  return postLeaveLedger(tx, {
    employeeId: original.employeeId, leaveTypeId: original.leaveTypeId,
    effectiveDate: input.effectiveDate, amount: original.amount.negated().toFixed(2), kind: "reversal",
    reason: input.reason, sourceType: "leave_ledger_entry", sourceId: original.id,
    idempotencyKey: input.idempotencyKey, policyVersionId: original.policyVersionId,
    createdBy: input.createdBy,
  });
};

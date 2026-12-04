// Temporary delegation of approvals (spec 38, APR-003; PRD §7 rule 4, §6.2 exceptions): a person lends their approver
// role to a substitute for a date range, with a reason. Everything here runs inside the caller's transaction, like
// `writeAudit`, `notify` and the rest of the engine.
//
// What a delegation does — and does not:
//   - the delegate may see and decide the delegator's pending steps, for requests inside the DELEGATOR's reach, on the
//     days it covers (see `routing.ts` → `delegateIneligibility`; the engine does the acting);
//   - nothing else moves: the step stays resolved to the delegator, and a decision by the delegate is recorded with
//     `delegatedFromUserId` and shown "on behalf of" in the history;
//   - only approvals are delegated in this release; a `permission` delegation is validated and then refused;
//   - delegation does not chain (A→B, B→C does not let C act for A), and loops are refused when they are made.
// "In force" is always a question about dates, answered live: the daily job only tidies `status` and writes the audit
// row, so a missed run can never extend a delegation.
import { type CreateDelegationInput, type DelegationItem, type DelegationStatus, type ApprovalPersonRef, PERMISSION_KEYS } from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { isDelegable } from "../access/non-delegable.js";
import { writeAudit } from "../audit.js";
import { dateOfIso, daysBetweenIso, isoDateOf } from "../dates.js";
import { AppError } from "../errors.js";
import { notify } from "../notify/notify.js";
import { getTenantContext, type TenantTransactionClient } from "../tenant-scope.js";
import { activeDelegationOn, tenantDay } from "./routing.js";

type Db = TenantTransactionClient;

const currentTenantId = (): string => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("Delegation runs inside a tenant context");
  return tenantId;
};

const NAME_SELECT = { id: true, name: true, email: true, employee: { select: { id: true, name: true } } } as const satisfies Prisma.UserSelect;
type NamedUser = Prisma.UserGetPayload<{ select: typeof NAME_SELECT }>;

const refOf = (user: NamedUser): ApprovalPersonRef => ({
  userId: user.id,
  employeeId: user.employee?.id ?? null,
  name: user.employee?.name ?? user.name ?? user.email,
});

const nameOf = (user: NamedUser): string => refOf(user).name;

const DISPLAY_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "3 Nov 2026" — a calendar date, so formatted in UTC whatever the server's zone. */
export const displayDay = (isoDate: string): string => DISPLAY_DATE.format(new Date(`${isoDate}T00:00:00.000Z`));

// ─── Reading what is in force ───────────────────────────────────────────────────────────────────

/** The users who may act for `delegatorUserId` on `day`. */
export const delegatesOf = async (tx: Pick<Db, "delegation">, delegatorUserId: string, day: Date): Promise<string[]> => {
  const rows = await tx.delegation.findMany({ where: { delegatorUserId, ...activeDelegationOn(day) }, select: { delegateUserId: true } });
  return [...new Set(rows.map((row) => row.delegateUserId))];
};

/** The approvers `delegateUserId` may act for on `day`. */
export const delegatorsOf = async (tx: Pick<Db, "delegation">, delegateUserId: string, day: Date): Promise<string[]> => {
  const rows = await tx.delegation.findMany({ where: { delegateUserId, ...activeDelegationOn(day) }, select: { delegatorUserId: true } });
  return [...new Set(rows.map((row) => row.delegatorUserId))];
};

/** Whether `delegateUserId` holds a delegation from `delegatorUserId` on `day`. */
export const isDelegateOn = async (tx: Pick<Db, "delegation">, delegatorUserId: string, delegateUserId: string, day: Date): Promise<boolean> =>
  (await tx.delegation.count({ where: { delegatorUserId, delegateUserId, ...activeDelegationOn(day) } })) > 0;

// ─── Loops ──────────────────────────────────────────────────────────────────────────────────────

export type DelegationEdge = { delegatorUserId: string; delegateUserId: string; fromDate: string; toDate: string };

/**
 * The first loop that adding `candidate` would close, as the user ids around it (`[A, B, A]`), or null. A loop counts
 * only when every delegation in it is in force on at least one common day — A→B in March and B→A in June is no loop.
 * `edges` are the delegations already in force or to come; pure, so the rule is tested without a database.
 */
export const findDelegationLoop = (edges: readonly DelegationEdge[], candidate: DelegationEdge): string[] | null => {
  const outgoing = new Map<string, DelegationEdge[]>();
  for (const edge of edges) outgoing.set(edge.delegatorUserId, [...(outgoing.get(edge.delegatorUserId) ?? []), edge]);

  // Depth-first from the candidate's delegate, looking for the candidate's delegator, narrowing the common days as it goes.
  const walk = (at: string, from: string, to: string, path: string[]): string[] | null => {
    if (at === candidate.delegatorUserId) return path;
    for (const edge of outgoing.get(at) ?? []) {
      const nextFrom = edge.fromDate > from ? edge.fromDate : from;
      const nextTo = edge.toDate < to ? edge.toDate : to;
      // The delegator is in the path from the start; reaching them again is the loop, anyone else twice is a detour.
      const revisits = edge.delegateUserId !== candidate.delegatorUserId && path.includes(edge.delegateUserId);
      if (nextFrom > nextTo || revisits) continue;
      const found = walk(edge.delegateUserId, nextFrom, nextTo, [...path, edge.delegateUserId]);
      if (found) return found;
    }
    return null;
  };

  return walk(candidate.delegateUserId, candidate.fromDate, candidate.toDate, [candidate.delegatorUserId, candidate.delegateUserId]);
};

// ─── Creating ───────────────────────────────────────────────────────────────────────────────────

export type DelegationActor = { userId: string };

/** The longest a delegation may be, in days, from the tenant's setting. */
const maxDaysOf = async (tx: Db, tenantId: string): Promise<number> =>
  (await tx.tenant.findUnique({ where: { id: tenantId }, select: { maxDelegationDays: true } }))?.maxDelegationDays ?? 30;

const validation = (message: string, field: string): AppError => new AppError(400, "VALIDATION_ERROR", message, field);

/**
 * `actor` lends their approvals to `input.delegateUserId` from `input.fromDate` to `input.toDate` (both inclusive,
 * calendar days in the tenant's zone). Refused with a 400 on the field at fault: a permission that can never be
 * delegated (role administration, payroll approval, audit access), a delegation of anything but approvals, a start in
 * the past, a range over the tenant's maximum, a delegate who cannot take it (not an active login of this company, or
 * the delegator themselves); and with a 409 for a loop or a duplicate of one already in force.
 */
export const createDelegation = async (tx: Db, actor: DelegationActor, input: CreateDelegationInput): Promise<DelegationItem> => {
  const tenantId = currentTenantId();

  if (input.kind === "permission") {
    const permission = input.permission ?? "";
    if (!(PERMISSION_KEYS as readonly string[]).includes(permission)) throw validation("That is not a permission", "permission");
    if (!isDelegable(permission)) {
      throw validation(`${permission} can never be delegated: role administration, payroll approval and audit access stay with their holders`, "permission");
    }
    throw validation("Only approvals can be delegated for now", "kind");
  }

  if (input.delegateUserId === actor.userId) throw validation("You cannot delegate to yourself", "delegateUserId");

  const today = await tenantDay(tx, tenantId);
  if (input.fromDate < today.iso) throw validation("A delegation cannot start in the past", "fromDate");
  const maxDays = await maxDaysOf(tx, tenantId);
  const length = daysBetweenIso(input.fromDate, input.toDate) + 1;
  if (length > maxDays) throw validation(`A delegation can last at most ${maxDays} day${maxDays === 1 ? "" : "s"}; this one is ${length}`, "toDate");

  const delegate = await tx.user.findUnique({ where: { id: input.delegateUserId }, select: { ...NAME_SELECT, status: true } });
  // Another tenant's user is simply not found: row-level security hides them.
  if (!delegate) throw validation("Choose someone from your company", "delegateUserId");
  if (delegate.status === "disabled") throw validation("That person's account is disabled", "delegateUserId");
  const delegateEmployee = delegate.employee ? await tx.employee.findUnique({ where: { id: delegate.employee.id }, select: { status: true } }) : null;
  if (delegateEmployee?.status === "exited") throw validation("That person has left the company", "delegateUserId");
  const delegator = await tx.user.findUniqueOrThrow({ where: { id: actor.userId }, select: NAME_SELECT });

  // One writer at a time per tenant: the loop check reads every delegation in force and then writes one.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`delegation:${tenantId}`}))`;

  const fromDay = dateOfIso(input.fromDate);
  const toDay = dateOfIso(input.toDate);
  const overlapping = await tx.delegation.findMany({
    where: { kind: "approvals", status: "active", fromDate: { lte: toDay }, toDate: { gte: fromDay } },
    select: { delegatorUserId: true, delegateUserId: true, fromDate: true, toDate: true },
  });
  if (overlapping.some((row) => row.delegatorUserId === actor.userId && row.delegateUserId === input.delegateUserId)) {
    throw new AppError(409, "CONFLICT", `You already delegate to ${nameOf(delegate)} on some of those days`);
  }
  const loop = findDelegationLoop(
    overlapping.map((row) => ({ delegatorUserId: row.delegatorUserId, delegateUserId: row.delegateUserId, fromDate: isoDateOf(row.fromDate), toDate: isoDateOf(row.toDate) })),
    { delegatorUserId: actor.userId, delegateUserId: input.delegateUserId, fromDate: input.fromDate, toDate: input.toDate },
  );
  if (loop) {
    const users = await tx.user.findMany({ where: { id: { in: loop } }, select: NAME_SELECT });
    const names = new Map(users.map((user) => [user.id, nameOf(user)]));
    throw new AppError(409, "CONFLICT", `This would make a delegation loop: ${loop.map((id) => names.get(id) ?? "someone").join(" → ")}`, "delegateUserId");
  }

  const row = await tx.delegation.create({
    data: {
      tenantId,
      delegatorUserId: actor.userId,
      delegateUserId: input.delegateUserId,
      kind: "approvals",
      fromDate: fromDay,
      toDate: toDay,
      reason: input.reason,
      createdBy: actor.userId,
    },
  });

  await writeAudit(tx, {
    tenantId,
    actorUserId: actor.userId,
    action: "delegation.create",
    recordType: "Delegation",
    recordId: row.id,
    diff: {
      delegate: { from: null, to: input.delegateUserId },
      kind: { from: null, to: "approvals" },
      fromDate: { from: null, to: input.fromDate },
      toDate: { from: null, to: input.toDate },
    },
    reason: input.reason,
  });

  // Both parties are told through the security category (NT-06): a delegation is a change in who may act for whom.
  const range = `${displayDay(input.fromDate)} to ${displayDay(input.toDate)}`;
  await notify(tx, {
    tenantId,
    type: "NT-06",
    recipients: [delegate.id],
    data: { changeSummary: `${nameOf(delegator)} has delegated their approvals to you from ${range}. Open Approvals to decide on their behalf.` },
  });
  await notify(tx, {
    tenantId,
    type: "NT-06",
    recipients: [delegator.id],
    data: { changeSummary: `You delegated your approvals to ${nameOf(delegate)} from ${range}.` },
  });

  return toItem({ ...row, delegator, delegate }, today.iso);
};

// ─── Ending ─────────────────────────────────────────────────────────────────────────────────────

export type RevokeActor = { userId: string; canManageAll: boolean };

/**
 * Takes a delegation back before its last day. The delegator may; so may HR (`approval:configure`) for anyone. A
 * delegation that is not the caller's to touch — or does not exist, or is another tenant's — is a 404; one already
 * ended or revoked is a 409.
 */
export const revokeDelegation = async (tx: Db, actor: RevokeActor, delegationId: string, reason: string): Promise<DelegationItem> => {
  const tenantId = currentTenantId();
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Delegation" WHERE "id" = ${delegationId} FOR UPDATE`;
  const row = locked.length > 0 ? await tx.delegation.findUnique({ where: { id: delegationId }, include: { delegator: { select: NAME_SELECT }, delegate: { select: NAME_SELECT } } }) : null;
  if (!row || (row.delegatorUserId !== actor.userId && !actor.canManageAll)) throw new AppError(404, "NOT_FOUND", "Delegation not found");
  if (row.status !== "active") throw new AppError(409, "CONFLICT", `This delegation has already ${row.status === "revoked" ? "been revoked" : "ended"}`);

  const now = new Date();
  const updated = await tx.delegation.update({
    where: { id: row.id },
    data: { status: "revoked", endedAt: now, endedBy: actor.userId, endReason: reason },
  });
  await writeAudit(tx, {
    tenantId,
    actorUserId: actor.userId,
    action: "delegation.revoke",
    recordType: "Delegation",
    recordId: row.id,
    diff: { status: { from: "active", to: "revoked" } },
    reason,
  });

  const byHr = row.delegatorUserId !== actor.userId;
  await notify(tx, {
    tenantId,
    type: "NT-06",
    recipients: [row.delegateUserId],
    data: { changeSummary: `${nameOf(row.delegator)}'s delegation of approvals to you has been withdrawn. You can no longer decide on their behalf.` },
  });
  await notify(tx, {
    tenantId,
    type: "NT-06",
    recipients: [row.delegatorUserId],
    data: { changeSummary: byHr ? `Your delegation of approvals to ${nameOf(row.delegate)} was withdrawn by an administrator.` : `You withdrew your delegation of approvals to ${nameOf(row.delegate)}.` },
  });

  const today = await tenantDay(tx, tenantId);
  return toItem({ ...updated, delegator: row.delegator, delegate: row.delegate }, today.iso);
};

/**
 * The daily sweep: delegations whose last day is before today in the tenant's zone become `ended`, each with an audit
 * row (`delegation.end`, source `job`). Nothing depends on it running — "in force" is judged by date — and a second run
 * finds nothing left. Returns how many it ended.
 */
export const endLapsedDelegations = async (tx: Db, actorUserId: string): Promise<number> => {
  const tenantId = currentTenantId();
  const today = await tenantDay(tx, tenantId);
  const lapsed = await tx.delegation.findMany({ where: { status: "active", toDate: { lt: today.day } }, select: { id: true, toDate: true } });
  let ended = 0;
  for (const { id, toDate } of lapsed) {
    // Conditional on still being active: a revoke that landed since the read wins, and is not overwritten.
    const result = await tx.delegation.updateMany({
      where: { id, status: "active" },
      data: { status: "ended", endedAt: new Date(), endReason: "Reached its last day" },
    });
    if (result.count === 0) continue;
    ended += 1;
    await writeAudit(tx, {
      tenantId,
      actorUserId,
      action: "delegation.end",
      recordType: "Delegation",
      recordId: id,
      diff: { status: { from: "active", to: "ended" }, toDate: { from: isoDateOf(toDate), to: isoDateOf(toDate) } },
    });
  }
  return ended;
};

// ─── Listing ────────────────────────────────────────────────────────────────────────────────────

type DelegationRow = Prisma.DelegationGetPayload<object> & { delegator: NamedUser; delegate: NamedUser };

export const toItem = (row: DelegationRow, todayIso: string): DelegationItem => {
  const fromDate = isoDateOf(row.fromDate);
  const toDate = isoDateOf(row.toDate);
  return {
    id: row.id,
    delegator: refOf(row.delegator),
    delegate: refOf(row.delegate),
    kind: row.kind,
    permission: row.permission,
    fromDate,
    toDate,
    reason: row.reason,
    status: row.status as DelegationStatus,
    inEffect: row.status === "active" && fromDate <= todayIso && todayIso <= toDate,
    createdAt: row.createdAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    endReason: row.endReason,
  };
};

export const DELEGATION_INCLUDE = { delegator: { select: NAME_SELECT }, delegate: { select: NAME_SELECT } } as const satisfies Prisma.DelegationInclude;

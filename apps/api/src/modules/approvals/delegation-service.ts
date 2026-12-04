// The delegation API behind /api/approvals/delegations (spec 38, APR-003): list, create, revoke. The rules — loops,
// the maximum length, what can never be delegated — live in lib/approvals/delegation.ts; this file wraps each action in
// its own transaction and shapes the rows.
import type { CreateDelegationInput, DelegationItem, DelegationListQuery, DelegationListResponse } from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { can } from "../../lib/access/rbac.js";
import { createDelegation, DELEGATION_INCLUDE, revokeDelegation, toItem } from "../../lib/approvals/delegation.js";
import { tenantDay } from "../../lib/approvals/routing.js";
import { AppError } from "../../lib/errors.js";
import { tenantPrisma, tenantTransaction } from "../../lib/tenant-scope.js";
import type { ApprovalContext } from "./approval-service.js";

const LIST_LIMIT = 200;

/**
 * `mine` (the default): delegations the caller gave or received. `all` is HR's view of the tenant and needs
 * `approval:configure`. Newest first.
 */
export const listDelegations = async (query: DelegationListQuery, ctx: ApprovalContext): Promise<DelegationListResponse> => {
  if (query.scope === "all" && can(ctx.access, "approval:configure") === "none") {
    throw new AppError(403, "FORBIDDEN", "You can only list your own delegations");
  }
  const where: Prisma.DelegationWhereInput = {
    ...(query.scope === "mine" ? { OR: [{ delegatorUserId: ctx.userId }, { delegateUserId: ctx.userId }] } : {}),
    ...(query.status === "all" ? {} : { status: query.status }),
  };
  const rows = await tenantPrisma.delegation.findMany({
    where,
    include: DELEGATION_INCLUDE,
    orderBy: [{ fromDate: "desc" }, { createdAt: "desc" }],
    take: LIST_LIMIT,
  });
  const { iso } = await tenantDay(tenantPrisma, ctx.tenantId);
  return { items: rows.map((row) => toItem(row, iso)) };
};

export const create = async (input: CreateDelegationInput, ctx: ApprovalContext): Promise<DelegationItem> =>
  tenantTransaction((tx) => createDelegation(tx, { userId: ctx.userId }, input));

export const revoke = async (id: string, reason: string, ctx: ApprovalContext): Promise<DelegationItem> =>
  tenantTransaction((tx) => revokeDelegation(tx, { userId: ctx.userId, canManageAll: can(ctx.access, "approval:configure") !== "none" }, id, reason));

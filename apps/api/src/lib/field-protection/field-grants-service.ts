// Ad-hoc field access on request (spec 27, PRD §7 rule 1 "grantable on request"). No route in this spec —
// "no new HR screens here" — a later spec's route calls this the same way core-hr's org-structure-service
// calls writeAudit inside tenantTransaction. Granting and revoking are both immediate, audited writes, not
// an approval workflow.
import type { FieldGroup } from "@hrms/shared";
import { writeAudit } from "../audit.js";
import { AppError } from "../errors.js";
import { tenantTransaction } from "../tenant-scope.js";

export type FieldGrantContext = { tenantId: string; actorUserId: string };

export type CreateFieldGrantInput = {
  userId: string;
  group: FieldGroup;
  /** Why access was requested — required (PRD §7 rule 6, same as role administration). */
  reason: string;
  expiresAt?: Date | null;
};

export type FieldGrantItem = {
  id: string;
  userId: string;
  group: FieldGroup;
  reason: string;
  grantedBy: string;
  grantedAt: Date;
  expiresAt: Date | null;
};

/**
 * Creates one grant and audits it in the same transaction. Refuses a self-grant (409) the same way role
 * administration refuses assigning yourself a role — nobody should be able to widen their own access to
 * salary, bank or medical data unsupervised, grant or role alike.
 */
export const createFieldGrant = async (input: CreateFieldGrantInput, ctx: FieldGrantContext): Promise<FieldGrantItem> => {
  if (input.userId === ctx.actorUserId) {
    throw new AppError(409, "CONFLICT", "You cannot grant yourself access to a protected field");
  }

  return tenantTransaction(async (tx) => {
    const created = await tx.fieldGrant.create({
      data: {
        tenantId: ctx.tenantId,
        userId: input.userId,
        group: input.group,
        reason: input.reason,
        grantedBy: ctx.actorUserId,
        expiresAt: input.expiresAt ?? null,
      },
    });

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "field_grant.create",
      recordType: "FieldGrant",
      recordId: created.id,
      diff: { group: { from: null, to: input.group }, userId: { from: null, to: input.userId } },
      reason: input.reason,
    });

    return created as FieldGrantItem;
  });
};

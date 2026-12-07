// An administrator resetting a locked-out person's second factor (spec 32). The person lost the phone AND the recovery
// codes, so nothing they hold can prove who they are; someone who may manage users does it for them, with a reason that
// stays on the audit row. Removing the factor also ends every session of that account, so a thief who got in with a stolen
// password and a stolen phone is out too, and tells the person. They sign in with their password and set up again — at
// once, if their role requires it.
import { MFA_NOTICES, sendMfaNotice } from "../../lib/mfa/mfa-notices.js";
import type { MfaResetInput } from "@hrms/shared";
import { writeAudit } from "../../lib/audit.js";
import { authScopeOf } from "../../lib/auth/auth-transaction.js";
import { AppError } from "../../lib/errors.js";
import { assertMayChangeUserAccount } from "../../lib/access/target-protection.js";
import { tenantTransaction } from "../../lib/tenant-scope.js";

type ResetContext = { tenantId: string; actorUserId: string };

export const resetUserMfa = async (userId: string, input: MfaResetInput, ctx: ResetContext, now = new Date()): Promise<void> => {
  // Checked before anything is read: nobody resets their own — that would make the reset a way round the code.
  if (userId === ctx.actorUserId) {
    throw new AppError(409, "CONFLICT", "You can't reset your own two-factor authentication. Ask another administrator to do it.");
  }

  await tenantTransaction(async (tx) => {
    // The scoped client only sees this tenant's users, so another tenant's id is simply not found.
    const target = await tx.user.findUnique({ where: { id: userId }, select: { id: true, status: true } });
    if (!target) throw new AppError(404, "NOT_FOUND", "User not found");
    // PLT-004: resetting a protected administrator's second factor is a security change: authority over them first.
    await assertMayChangeUserAccount(tx, ctx, userId, "reset the two-factor sign-in of");

    const factor = await tx.mfaFactor.findFirst({ where: { userId, confirmedAt: { not: null } }, select: { id: true } });
    if (!factor) throw new AppError(409, "CONFLICT", "This person has no two-factor authentication to reset");

    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.mfaFactor.deleteMany({ where: { userId } });
    // A password step they have already passed must not turn into a session after the reset.
    await tx.mfaChallenge.updateMany({ where: { userId, closedAt: null }, data: { closedAt: now } });
    const revoked = await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "mfa.reset",
      recordType: "User",
      recordId: userId,
      diff: { method: { from: "totp", to: null }, sessions: { from: revoked.count, to: 0 } },
      reason: input.reason,
    });
    await sendMfaNotice(authScopeOf(tx, ctx.tenantId), userId, MFA_NOTICES.resetByAdmin);
  });
};

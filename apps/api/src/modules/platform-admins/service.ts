// The platform console's own accounts (spec 32). A platform admin has no tenant, so there is no Settings → Users for them;
// this is where one who lost their phone and recovery codes is reset by another. The tenant-side reset lives in
// settings/mfa-admin-service.ts.
import type { MfaResetInput } from "@hrms/shared";
import { Role } from "@hrms/shared";
import { writeAudit } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { platformPrisma } from "../../lib/prisma.js";

export type PlatformAdminItem = {
  id: string;
  email: string;
  name: string | null;
  status: string;
  lastSignIn: string | null;
  mfaEnrolled: boolean;
};

export const listPlatformAdmins = async (): Promise<PlatformAdminItem[]> => {
  const users = await platformPrisma.user.findMany({
    where: { tenantId: null, role: Role.PlatformAdmin },
    select: { id: true, email: true, name: true, status: true, lastSignIn: true, mfaFactors: { where: { confirmedAt: { not: null } }, select: { id: true } } },
    orderBy: { email: "asc" },
  });
  return users.map((user) => ({
    id: user.id,
    email: user.email,
    name: user.name,
    status: user.status,
    lastSignIn: user.lastSignIn ? user.lastSignIn.toISOString() : null,
    mfaEnrolled: user.mfaFactors.length > 0,
  }));
};

/** Removes a platform admin's factor and signs them out everywhere. Not your own, and only a platform admin's — a tenant user's id is "not found". */
export const resetPlatformAdminMfa = async (userId: string, input: MfaResetInput, actorUserId: string, now = new Date()): Promise<void> => {
  if (userId === actorUserId) {
    throw new AppError(409, "CONFLICT", "You can't reset your own two-factor authentication. Ask another platform admin to do it.");
  }

  await platformPrisma.$transaction(async (tx) => {
    const target = await tx.user.findFirst({ where: { id: userId, tenantId: null, role: Role.PlatformAdmin }, select: { id: true } });
    if (!target) throw new AppError(404, "NOT_FOUND", "Platform admin not found");

    const factor = await tx.mfaFactor.findFirst({ where: { userId, confirmedAt: { not: null } }, select: { id: true } });
    if (!factor) throw new AppError(409, "CONFLICT", "This person has no two-factor authentication to reset");

    await tx.mfaRecoveryCode.deleteMany({ where: { userId } });
    await tx.mfaFactor.deleteMany({ where: { userId } });
    await tx.mfaChallenge.updateMany({ where: { userId, closedAt: null }, data: { closedAt: now } });
    const revoked = await tx.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });

    // No notice: a platform admin has no tenant, and `notify()` is tenant-only (logged in todos.md).
    await writeAudit(tx, {
      tenantId: null,
      actorUserId,
      action: "mfa.reset",
      recordType: "User",
      recordId: userId,
      diff: { method: { from: "totp", to: null }, sessions: { from: revoked.count, to: 0 } },
      reason: input.reason,
    });
  });
};

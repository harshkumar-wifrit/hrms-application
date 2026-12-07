// The notice a person gets when their second factor changes (spec 32, NT-06 "access change"): turned on or off, the
// recovery codes replaced or used, reset by an administrator. Mandatory and security-category like every NT-06, so
// preferences cannot switch it off. It goes through `notify()` inside the caller's transaction, so the notice exists only
// if the change committed. A platform admin has no tenant, `notify()` is tenant-only, and so for them nothing is sent.
import { notify } from "../notify/notify.js";
import type { AuthTransaction } from "../auth/auth-transaction.js";

export const MFA_NOTICES = {
  enabled: "Two-factor authentication was turned on for your account.",
  disabled: "Two-factor authentication was turned off for your account.",
  recoveryCodesReplaced: "The recovery codes for your account were replaced. The old ones no longer work.",
  replaced: "The authenticator app for your account was replaced. The old app and the old recovery codes no longer work.",
  resetByAdmin: "An administrator reset two-factor authentication on your account. You will be asked to set it up again.",
  recoveryCodeUsed: (remaining: number): string =>
    `A recovery code was used to sign in to your account. ${remaining} ${remaining === 1 ? "code is" : "codes are"} left. If this was not you, change your password and contact your administrator.`,
} as const;

export const sendMfaNotice = async (scope: AuthTransaction, userId: string, changeSummary: string, actorName?: string): Promise<boolean> => {
  if (!scope.tenantTx || !scope.tenantId) return false;
  await notify(scope.tenantTx, {
    tenantId: scope.tenantId,
    type: "NT-06",
    recipients: [userId],
    data: actorName ? { changeSummary, actorName } : { changeSummary },
    link: "/settings?tab=security",
  });
  return true;
};

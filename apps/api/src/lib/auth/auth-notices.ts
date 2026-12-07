// The emails the auth flows send (spec 31). All are NT-05 "Account created or password reset", a mandatory security
// notice: preferences cannot switch it off. Each goes through `notify()` inside the caller's transaction, so an invite
// or a lock notice exists only if the change that raised it committed.
//
// A platform admin has no tenant, and `notify()` is tenant-only, so for them every function here does nothing and
// returns false. Recovery for a platform admin is therefore not available by email yet (logged in todos.md).
import { INVITE_LINK_TTL_MINUTES, RESET_LINK_TTL_MINUTES } from "@hrms/shared";
import { allowHolderIds, keepEffectiveHolders } from "../access/access.js";
import { can } from "../access/rbac.js";
import { notify } from "../notify/notify.js";
import { describeLinkLifetime, issueAuthLink, type AuthLinkPurpose } from "./auth-links.js";
import type { AuthTransaction } from "./auth-transaction.js";

type Person = { id: string; name: string | null; email: string; employee?: { name: string } | null };

/** The employee's name wins (it is the HR record), then the name given at invite, then the email. */
export const personName = (person: Pick<Person, "name" | "email" | "employee">): string => person.employee?.name ?? person.name ?? person.email;

const TTL: Record<AuthLinkPurpose, number> = { reset: RESET_LINK_TTL_MINUTES, invite: INVITE_LINK_TTL_MINUTES };

const EVENT: Record<AuthLinkPurpose, string> = {
  invite: "An account was created for you. Open the link below to choose your password and sign in",
  reset: "A password reset was requested for your account. Open the link below to choose a new password",
};

/**
 * Issues a one-time link for `person` and emails it. Any earlier open link of the same kind stops working. The
 * link itself is built when the email is composed (see auth-links.ts) — the notice carries only the row's id.
 */
export const sendAuthLink = async (scope: AuthTransaction, person: Person, purpose: AuthLinkPurpose): Promise<boolean> => {
  if (!scope.tenantTx || !scope.tenantId) return false;
  const link = await issueAuthLink(scope.db, { userId: person.id, purpose, ttlMinutes: TTL[purpose] });
  await notify(scope.tenantTx, {
    tenantId: scope.tenantId,
    type: "NT-05",
    recipients: [person.id],
    data: { userName: personName(person), event: EVENT[purpose], expiresIn: describeLinkLifetime(TTL[purpose]), linkId: link.id },
  });
  return true;
};

/** A plain notice that something happened to the account (no link): locked, password changed or reset. */
export const sendAccountNotice = async (scope: AuthTransaction, recipient: Person, event: string): Promise<boolean> => {
  if (!scope.tenantTx || !scope.tenantId) return false;
  await notify(scope.tenantTx, {
    tenantId: scope.tenantId,
    type: "NT-05",
    recipients: [recipient.id],
    data: { userName: personName(recipient), event },
    // The sign-in page: the person is not necessarily signed in, and the notice mentions nothing else to open.
    link: "/login",
  });
  return true;
};

/**
 * "The user and HR are notified" (PLT-008): everyone whose role edits every employee — HR Admin, and any custom role
 * cloned from it — except the person themselves, who is told separately.
 */
export const notifyHrOfReset = async (scope: AuthTransaction, subject: Person): Promise<number> => {
  const tx = scope.tenantTx;
  if (!tx) return 0;
  const holders = await tx.userRole.findMany({
    where: {
      role: { status: "active", grants: { some: { permission: "employee:write", scope: "all" } } },
      user: { status: { not: "disabled" }, id: { not: subject.id } },
    },
    select: { user: { select: { id: true, name: true, email: true, employee: { select: { name: true } } } } },
  });
  // Spec 78 §11: an individual Allow of `employee:write` at `all` counts too, and an individual Deny removes a role holder.
  const allowIds = (await allowHolderIds(tx, "employee:write", "all")).filter((id) => id !== subject.id);
  const allowUsers = allowIds.length
    ? await tx.user.findMany({ where: { id: { in: allowIds }, status: { not: "disabled" } }, select: { id: true, name: true, email: true, employee: { select: { name: true } } } })
    : [];
  const candidates = new Map([...holders.map((holder) => [holder.user.id, holder.user] as const), ...allowUsers.map((user) => [user.id, user] as const)]);
  const kept = new Set(await keepEffectiveHolders(tx, [...candidates.keys()], (access) => can(access, "employee:write") === "all"));
  const recipients = new Map([...candidates].filter(([id]) => kept.has(id)));
  for (const recipient of recipients.values()) {
    await sendAccountNotice(scope, recipient, `The password for ${personName(subject)}'s account (${subject.email}) was reset`);
  }
  return recipients.size;
};

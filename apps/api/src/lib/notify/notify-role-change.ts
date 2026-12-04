import { notify } from "./notify.js";
import type { TenantTransactionClient } from "../tenant-scope.js";

/** Everything the in-app notification NT-06 needs about one permission change. */
export type RoleChangeNotice = {
  tenantId: string;
  /** The user whose access changed; null for a change to a role itself, which may touch many users. */
  userId: string | null;
  /** The role involved; `roleId` is null for a change of the primary role label, which names no single role. */
  roleId: string | null;
  roleName: string;
  /** What happened, as the audit action: `user_role.assign`, `role.update_grants`, … */
  action: string;
  actorUserId: string;
  reason: string;
};

type PersonRow = { id: string; name: string | null; email: string; employee: { name: string } | null };

const personName = (row: Pick<PersonRow, "name" | "email" | "employee"> | null | undefined): string =>
  row?.employee?.name ?? row?.name ?? row?.email ?? "someone";

const quote = (roleName: string): string => `“${roleName}”`;

/** The sentence the person whose access changed reads. */
export const summaryForAffected = (notice: Pick<RoleChangeNotice, "action" | "roleName">): string => {
  const role = quote(notice.roleName);
  switch (notice.action) {
    case "user_role.assign":
      return `The role ${role} was assigned to you.`;
    case "user_role.revoke":
      return `The role ${role} was removed from you.`;
    case "user.role_change":
      return `Your main role was changed to ${role}.`;
    case "role.update_grants":
      return `The permissions of your role ${role} were changed.`;
    case "role.deactivate":
      return `Your role ${role} was deactivated.`;
    case "role.reactivate":
      return `Your role ${role} was reactivated.`;
    case "role.require_mfa":
      return `Your role ${role} now requires two-factor authentication. Set it up under Settings → Security.`;
    case "role.unrequire_mfa":
      return `Your role ${role} no longer requires two-factor authentication.`;
    default:
      return `Your access changed: ${notice.action.replaceAll("_", " ").replaceAll(".", " ")} ${role}.`;
  }
};

/** The sentence the admin who made the change reads, naming who it was for. */
export const summaryForActor = (notice: Pick<RoleChangeNotice, "action" | "roleName">, who: string, holders: number): string => {
  const role = quote(notice.roleName);
  switch (notice.action) {
    case "user_role.assign":
      return `You assigned the role ${role} to ${who}.`;
    case "user_role.revoke":
      return `You removed the role ${role} from ${who}.`;
    case "user.role_change":
      return `You changed ${who}’s main role to ${role}.`;
    case "role.update_grants":
      return `You changed the permissions of the role ${role} (${holders} ${holders === 1 ? "person holds" : "people hold"} it).`;
    case "role.deactivate":
      return `You deactivated the role ${role} (${holders} ${holders === 1 ? "person holds" : "people hold"} it).`;
    case "role.reactivate":
      return `You reactivated the role ${role}.`;
    case "role.clone":
      return `You created the role ${role}.`;
    case "role.require_mfa":
      return `You made the role ${role} require two-factor authentication (${holders} ${holders === 1 ? "person holds" : "people hold"} it).`;
    case "role.unrequire_mfa":
      return `You stopped the role ${role} requiring two-factor authentication (${holders} ${holders === 1 ? "person holds" : "people hold"} it).`;
    default:
      return `You made an access change: ${notice.action.replaceAll("_", " ").replaceAll(".", " ")} ${role}.`;
  }
};

/**
 * NT-06 (PRD §7 rule 6, §16): everyone whose access just changed, and the admin who changed it, are told. Every
 * role-administration write calls this at the end of its transaction, so the notice commits or rolls back with
 * the change — and with the audit row that records why. The reason itself stays on the audit row; the notice says
 * what changed and who changed it.
 *
 * NT-06 is a mandatory security notice: whatever the preferences say, the in-app item is written and the email goes.
 */
export const notifyRoleChange = async (tx: TenantTransactionClient, notice: RoleChangeNotice): Promise<void> => {
  const holderRows = notice.userId
    ? [{ userId: notice.userId }]
    : notice.roleId
      ? await tx.userRole.findMany({ where: { roleId: notice.roleId }, select: { userId: true } })
      : [];
  const affectedIds = [...new Set(holderRows.map((row) => row.userId))];

  const personSelect = { id: true, name: true, email: true, employee: { select: { name: true } } } as const;
  const people = await tx.user.findMany({ where: { id: { in: [notice.actorUserId, ...affectedIds] } }, select: personSelect });
  const byId = new Map(people.map((person) => [person.id, person]));
  const actorName = personName(byId.get(notice.actorUserId));

  // Whoever acted is told what they did, not that "a role was changed for you" — even when they also hold the role.
  const toTell = affectedIds.filter((id) => id !== notice.actorUserId);
  if (toTell.length > 0) {
    await notify(tx, {
      tenantId: notice.tenantId,
      type: "NT-06",
      recipients: toTell,
      data: { changeSummary: summaryForAffected(notice), actorName },
    });
  }

  const who = notice.userId ? personName(byId.get(notice.userId)) : "";
  await notify(tx, {
    tenantId: notice.tenantId,
    type: "NT-06",
    recipients: [notice.actorUserId],
    data: { changeSummary: summaryForActor(notice, who, affectedIds.length) },
  });
};

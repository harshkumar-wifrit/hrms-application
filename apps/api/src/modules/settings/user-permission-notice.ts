// The affected user's in-app notice for an individual permission change (spec 78, decision D-78-2; PRD §7 rule 6).
// Raised inside the change's own transaction, like `notifyRoleChange`, so it exists if and only if the change commits.
import { PERMISSION_DESCRIPTIONS, type PermissionKey } from "@hrms/shared";
import { notify } from "../../lib/notify/notify.js";
import type { TenantTransactionClient } from "../../lib/tenant-scope.js";

export const PERMISSION_CHANGED_NOTICE = "USER-PERMISSION-CHANGED";

const SCOPE_WORDS: Record<string, string> = {
  all: "everyone",
  entity: "one legal entity",
  branch: "one branch",
  department: "one department",
  team: "their team",
  self: "their own record",
};

/** "Upload employee documents" — the plain description, or the key itself for one that is no longer described. */
export const permissionLabel = (permission: string): string => PERMISSION_DESCRIPTIONS[permission as PermissionKey] ?? permission;

/** One change as a phrase: "Upload employee documents: denied", "Edit employee records: allowed (their own record)". */
export const describeOverrideChange = (permission: string, to: { effect: "allow" | "deny"; scope: string | null } | null): string => {
  const label = permissionLabel(permission);
  if (!to) return `${label}: back to role default`;
  if (to.effect === "deny") return `${label}: denied`;
  return `${label}: allowed (${SCOPE_WORDS[to.scope ?? ""] ?? to.scope ?? "?"})`;
};

type Person = { name: string | null; email: string; employee: { name: string } | null };
const personName = (person: Person | null): string | null => (person ? (person.employee?.name ?? person.name ?? person.email) : null);

/**
 * Tells the person whose individual permissions changed. In-app only (email is P1). The actor's name is added when the
 * actor is a person; "system" changes carry none. Returns whether a notice was written.
 */
export const notifyPermissionChange = async (
  tx: TenantTransactionClient,
  notice: { tenantId: string; userId: string; actorUserId: string; summary: string },
): Promise<boolean> => {
  if (notice.userId === notice.actorUserId) return false;
  const actor =
    notice.actorUserId === "system"
      ? null
      : await tx.user.findUnique({ where: { id: notice.actorUserId }, select: { name: true, email: true, employee: { select: { name: true } } } });
  const actorName = personName(actor);
  const result = await notify(tx, {
    tenantId: notice.tenantId,
    type: PERMISSION_CHANGED_NOTICE,
    recipients: [notice.userId],
    data: actorName ? { changeSummary: notice.summary, actorName } : { changeSummary: notice.summary },
  });
  return result.created.length > 0;
};

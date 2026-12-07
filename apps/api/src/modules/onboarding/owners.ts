// Who owns an onboarding task (spec 46, AU-07): resolved once, when the joining is confirmed.
//   - manager: the joiner's primary manager AS OF THE JOINING DATE (spec 35 reporting lines), through their login;
//   - role: a pool of every active holder of the role whose assignment reaches the joiner (an unscoped assignment, or
//     one narrowed to the joiner's legal entity, branch or department);
//   - user: the named user, if still active;
//   - joiner: the joiner's own login (resolved when they look, so a login created later still sees it).
// Nobody resolvable (no manager, an empty pool, a disabled user, someone who has not joined yet) → the task goes to HR: the holders of
// `onboarding:manage` whose scope reaches the joiner, flagged `ownerFallback`. Nothing is ever dropped silently.
// The joiner is never an owner of someone else's item, and never a member of their own task's pool. Nobody who has not
// operationally joined (a pre-joiner or unconfirmed joiner, `notYetJoined`) owns a task: they can open only their own
// joining form, so the task would sit unseen.
import type { OnboardingOwner } from "@hrms/shared";
import { allowHolderIds, loadAccess } from "../../lib/access/access.js";
import { canReachEmployee } from "../../lib/access/scope.js";
import { dateOfIso } from "../../lib/dates.js";
import { notYetJoined } from "../../lib/onboarding/joining-access.js";
import type { TaskOwner } from "../../lib/tasks/tasks.js";
import type { TenantTransactionClient } from "../../lib/tenant-scope.js";

type Tx = TenantTransactionClient;

export type JoinerPlacement = {
  id: string;
  tenantId: string;
  legalEntityId: string;
  branchId: string | null;
  departmentId: string | null;
  designationId: string | null;
};

/** Of `userIds`, those with a live login who may be handed work: not the joiner, and joined (or not an employee). */
const activeUserIds = async (tx: Tx, tenantId: string, userIds: readonly string[], excludeEmployeeId: string): Promise<string[]> => {
  if (userIds.length === 0) return [];
  const rows = await tx.user.findMany({
    where: { id: { in: [...userIds] }, status: { not: "disabled" }, OR: [{ employeeId: null }, { employeeId: { not: excludeEmployeeId } }] },
    select: { id: true, employeeId: true },
  });
  const notJoined = await notYetJoined(tx, tenantId, rows.flatMap((row) => (row.employeeId ? [row.employeeId] : [])));
  const live = new Set(rows.filter((row) => !row.employeeId || !notJoined.has(row.employeeId)).map((row) => row.id));
  return userIds.filter((id) => live.has(id));
};

/** The joiner's primary manager on `onDate`, as a login. Null when they have no manager then, or the manager has no live login or has not joined. */
export const managerUserIdOn = async (tx: Tx, tenantId: string, employeeId: string, onDate: string): Promise<string | null> => {
  const day = dateOfIso(onDate);
  const line = await tx.reportingLine.findFirst({
    where: { employeeId, kind: "primary", effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] },
    select: { managerEmployeeId: true },
  });
  // A joining date before the first line (a manager set later): fall back to the current manager.
  const managerEmployeeId =
    line?.managerEmployeeId ?? (await tx.employee.findUnique({ where: { id: employeeId }, select: { managerId: true } }))?.managerId ?? null;
  if (!managerEmployeeId) return null;
  const user = await tx.user.findFirst({ where: { employeeId: managerEmployeeId, status: { not: "disabled" } }, select: { id: true } });
  if (!user || (await notYetJoined(tx, tenantId, [managerEmployeeId])).has(managerEmployeeId)) return null;
  return user.id;
};

/** Active holders of `roleId` whose assignment reaches the joiner's placement, oldest assignment first. */
export const rolePoolUserIds = async (tx: Tx, roleId: string, joiner: JoinerPlacement): Promise<string[]> => {
  const assignments = await tx.userRole.findMany({
    where: {
      roleId,
      role: { status: "active" },
      OR: [
        { scopeEntityId: null, scopeBranchId: null, scopeDepartmentId: null },
        { scopeEntityId: joiner.legalEntityId },
        ...(joiner.branchId ? [{ scopeBranchId: joiner.branchId }] : []),
        ...(joiner.departmentId ? [{ scopeDepartmentId: joiner.departmentId }] : []),
      ],
    },
    orderBy: [{ grantedAt: "asc" }, { id: "asc" }],
    select: { userId: true },
  });
  return activeUserIds(tx, joiner.tenantId, [...new Set(assignments.map((row) => row.userId))], joiner.id);
};

/** HR for a joiner: every live holder of `onboarding:manage` whose scope reaches them. */
export const onboardingManagerUserIds = async (tx: Tx, tenantId: string, joinerId: string): Promise<string[]> => {
  const holders = await tx.userRole.findMany({
    where: { role: { status: "active", grants: { some: { permission: "onboarding:manage" } } } },
    orderBy: [{ grantedAt: "asc" }, { id: "asc" }],
    select: { userId: true },
  });
  // Spec 78 §11: individual Allow holders are candidates too; everyone is then judged on effective access below (a Deny excludes).
  const allowIds = await allowHolderIds(tx, "onboarding:manage");
  const candidates = await activeUserIds(tx, tenantId, [...new Set([...holders.map((row) => row.userId), ...allowIds])], joinerId);
  const users = await tx.user.findMany({ where: { id: { in: candidates } }, select: { id: true, employeeId: true } });
  const reaching: string[] = [];
  for (const id of candidates) {
    const user = users.find((row) => row.id === id);
    if (!user) continue;
    const access = await loadAccess(tx, { id: user.id, employeeId: user.employeeId });
    if (await canReachEmployee(tx, access, "onboarding:manage", joinerId)) reaching.push(user.id);
  }
  return reaching;
};

/** One template owner, resolved for this joiner. `hrFallback` is computed once by the caller and reused. */
export const resolveOwner = async (
  tx: Tx,
  owner: OnboardingOwner,
  joiner: JoinerPlacement,
  joiningDate: string,
  hrFallback: () => Promise<string[]>,
): Promise<TaskOwner> => {
  switch (owner.type) {
    case "joiner":
      return { type: "joiner" };
    case "manager": {
      const managerId = await managerUserIdOn(tx, joiner.tenantId, joiner.id, joiningDate);
      return managerId ? { type: "user", userIds: [managerId] } : { type: "user", userIds: await hrFallback(), fallback: true };
    }
    case "user": {
      const live = await activeUserIds(tx, joiner.tenantId, [owner.userId], joiner.id);
      return live.length ? { type: "user", userIds: live } : { type: "user", userIds: await hrFallback(), fallback: true };
    }
    case "role": {
      const pool = await rolePoolUserIds(tx, owner.roleId, joiner);
      return pool.length
        ? { type: "role_pool", roleId: owner.roleId, userIds: pool }
        : { type: "role_pool", roleId: owner.roleId, userIds: await hrFallback(), fallback: true };
    }
  }
};

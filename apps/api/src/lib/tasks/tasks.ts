// Module tasks (spec 46, TSK-006): one list every module writes to, through `createTasks` / `createTaskBundle` inside
// its own transaction — like `notify` and `writeAudit`. No route creates a free-form task (manual tasks are TSK-001, P2).
//
// Ownership:
//   - `user`: named users (`ownerUserIds`), resolved by the module at creation;
//   - `role_pool`: every holder of a role whose assignment reaches the subject, resolved at creation and stored in
//     `ownerUserIds` — when one of them completes it, it leaves every pool member's list;
//   - `joiner`: the subject employee's own login, whoever it is when they look (no user id is stored).
// Owning a task gives its owners the task itself (title, subject's name and code, due date) — never the subject's
// record. Idempotent by construction: a bundle is unique per (source type, source id) and a task per
// (source type, source id, item key), so a module that runs twice creates nothing new.
import type { TaskStatus as SharedTaskStatus, TaskView } from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit } from "../audit.js";
import { dateOfIso, isoDateOf } from "../dates.js";
import type { TenantTransactionClient } from "../tenant-scope.js";

type Tx = TenantTransactionClient;

export type TaskOwner =
  | { type: "user"; userIds: readonly string[]; fallback?: boolean }
  | { type: "role_pool"; roleId: string; userIds: readonly string[]; fallback?: boolean }
  | { type: "joiner" };

export type NewTask = {
  itemKey: string;
  title: string;
  description?: string | null;
  owner: TaskOwner;
  /** `YYYY-MM-DD`; null for a task with no due date. */
  dueDate: string | null;
  reminderLeadDays?: number;
};

export type TaskSource = { tenantId: string; sourceType: string; sourceId: string; subjectEmployeeId: string; actorUserId: string };

const ownerColumns = (owner: TaskOwner) => {
  switch (owner.type) {
    case "user":
      return { ownerType: "user" as const, ownerRoleId: null, ownerUserIds: [...new Set(owner.userIds)], ownerFallback: owner.fallback ?? false };
    case "role_pool":
      return { ownerType: "role_pool" as const, ownerRoleId: owner.roleId, ownerUserIds: [...new Set(owner.userIds)], ownerFallback: owner.fallback ?? false };
    case "joiner":
      return { ownerType: "joiner" as const, ownerRoleId: null, ownerUserIds: [], ownerFallback: false };
  }
};

/**
 * Creates the tasks of one source inside the caller's transaction. A task that already exists for the same item is
 * left as it is (idempotent). Returns the ids of the tasks created by THIS call, so the caller notifies only those.
 */
export const createTasks = async (tx: Tx, source: TaskSource, tasks: readonly NewTask[], bundleId: string | null = null): Promise<string[]> => {
  if (tasks.length === 0) return [];
  const existing = new Set(
    (
      await tx.task.findMany({
        where: { sourceType: source.sourceType, sourceId: source.sourceId, itemKey: { in: tasks.map((task) => task.itemKey) } },
        select: { itemKey: true },
      })
    ).map((row) => row.itemKey),
  );
  const fresh = tasks.filter((task) => !existing.has(task.itemKey));
  if (fresh.length === 0) return [];

  await tx.task.createMany({
    data: fresh.map((task) => ({
      tenantId: source.tenantId,
      bundleId,
      sourceType: source.sourceType,
      sourceId: source.sourceId,
      itemKey: task.itemKey,
      subjectEmployeeId: source.subjectEmployeeId,
      title: task.title,
      description: task.description ?? null,
      ...ownerColumns(task.owner),
      dueDate: task.dueDate ? dateOfIso(task.dueDate) : null,
      reminderLeadDays: task.reminderLeadDays ?? 0,
      createdBy: source.actorUserId,
    })),
    skipDuplicates: true,
  });
  const created = await tx.task.findMany({
    where: { sourceType: source.sourceType, sourceId: source.sourceId, itemKey: { in: fresh.map((task) => task.itemKey) } },
    select: { id: true },
  });
  return created.map((row) => row.id);
};

export type BundleResult = { bundleId: string; created: boolean; taskIds: string[] };

/**
 * One bundle and its tasks (AU-07). A second call for the same source returns the existing bundle and creates nothing:
 * the caller holds a lock on its source row, and the unique (tenant, source type, source id) index backs that up.
 */
export const createTaskBundle = async (
  tx: Tx,
  source: TaskSource & { title: string; templateVersionId: string | null },
  tasks: readonly NewTask[],
): Promise<BundleResult> => {
  const found = await tx.taskBundle.findFirst({ where: { sourceType: source.sourceType, sourceId: source.sourceId }, select: { id: true } });
  if (found) return { bundleId: found.id, created: false, taskIds: [] };
  const bundle = await tx.taskBundle.create({
    data: {
      tenantId: source.tenantId,
      sourceType: source.sourceType,
      sourceId: source.sourceId,
      subjectEmployeeId: source.subjectEmployeeId,
      title: source.title,
      templateVersionId: source.templateVersionId,
      createdBy: source.actorUserId,
    },
  });
  const taskIds = await createTasks(tx, source, tasks, bundle.id);
  await writeAudit(tx, {
    tenantId: source.tenantId,
    actorUserId: source.actorUserId,
    action: "task.bundle_create",
    recordType: "TaskBundle",
    recordId: bundle.id,
    diff: {
      source: { from: null, to: `${source.sourceType}:${source.sourceId}` },
      taskCount: { from: null, to: taskIds.length },
    },
  });
  return { bundleId: bundle.id, created: true, taskIds };
};

/** Cancels every open task matching `where` (one statement, in the caller's transaction). Returns how many. */
export const cancelOpenTasks = async (
  tx: Tx,
  where: Prisma.TaskWhereInput,
  params: { tenantId: string; actorUserId: string; reason: string; recordType: string; recordId: string },
): Promise<number> => {
  const now = new Date();
  const result = await tx.task.updateMany({
    where: { ...where, status: "open" },
    data: { status: "cancelled", cancelledAt: now, cancelledBy: params.actorUserId, cancelReason: params.reason },
  });
  if (result.count > 0) {
    await writeAudit(tx, {
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      action: "task.cancel",
      recordType: params.recordType,
      recordId: params.recordId,
      diff: { cancelledTasks: { from: null, to: result.count } },
      reason: params.reason,
    });
  }
  return result.count;
};

// ─── Reading ─────────────────────────────────────────────────────────────────────────────────────

export type TaskViewer = { userId: string; employeeId: string | null };

/** The tasks a viewer owns: named, in a pool they are part of, or their own as the joiner. */
export const ownedBy = (viewer: TaskViewer): Prisma.TaskWhereInput => ({
  OR: [
    { ownerUserIds: { has: viewer.userId } },
    ...(viewer.employeeId ? [{ ownerType: "joiner" as const, subjectEmployeeId: viewer.employeeId }] : []),
  ],
});

export const TASK_VIEW_SELECT = {
  id: true,
  title: true,
  description: true,
  sourceType: true,
  itemKey: true,
  ownerType: true,
  ownerRoleId: true,
  ownerUserIds: true,
  ownerFallback: true,
  dueDate: true,
  status: true,
  completedAt: true,
  completedBy: true,
  note: true,
  cancelReason: true,
  subject: { select: { id: true, name: true, code: true } },
} as const satisfies Prisma.TaskSelect;

export type TaskRow = Prisma.TaskGetPayload<{ select: typeof TASK_VIEW_SELECT }>;

/** Tasks the owner cannot tick off by hand: a joiner's form item closes when they submit it. */
export const SYSTEM_COMPLETED_SOURCES: ReadonlySet<string> = new Set(["joining_form"]);

/** Names for the owner column and the "completed by" line: roles and users of the tenant, looked up in two queries. */
export const loadTaskNames = async (tx: Pick<Tx, "roleDefinition" | "user">, rows: readonly TaskRow[]) => {
  const roleIds = [...new Set(rows.map((row) => row.ownerRoleId).filter((id): id is string => id !== null))];
  const userIds = [...new Set(rows.flatMap((row) => [...(row.ownerType === "user" ? row.ownerUserIds : []), ...(row.completedBy ? [row.completedBy] : [])]))];
  const roles = roleIds.length ? await tx.roleDefinition.findMany({ where: { id: { in: roleIds } }, select: { id: true, name: true } }) : [];
  const users = userIds.length
    ? await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true, employee: { select: { name: true } } } })
    : [];
  return {
    roles: new Map(roles.map((role) => [role.id, role.name])),
    users: new Map(users.map((user) => [user.id, user.employee?.name ?? user.name ?? user.email])),
  };
};

export const toTaskView = (
  row: TaskRow,
  names: Awaited<ReturnType<typeof loadTaskNames>>,
  today: string,
  viewer: TaskViewer | null,
  link: string | null,
): TaskView => {
  const dueDate = row.dueDate ? isoDateOf(row.dueDate) : null;
  const ownerLabel =
    row.ownerType === "joiner"
      ? `${row.subject.name} (joiner)`
      : row.ownerType === "role_pool"
        ? (names.roles.get(row.ownerRoleId ?? "") ?? "Role")
        : row.ownerUserIds.map((id) => names.users.get(id) ?? "Former user").join(", ") || "Nobody";
  const owns = viewer
    ? row.ownerUserIds.includes(viewer.userId) || (row.ownerType === "joiner" && viewer.employeeId === row.subject.id)
    : false;
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    subject: { employeeId: row.subject.id, name: row.subject.name, code: row.subject.code },
    owner: { type: row.ownerType, label: ownerLabel, fallback: row.ownerFallback },
    dueDate,
    status: row.status as SharedTaskStatus,
    overdue: row.status === "open" && dueDate !== null && dueDate < today,
    completedAt: row.completedAt?.toISOString() ?? null,
    completedBy: row.completedBy ? (names.users.get(row.completedBy) ?? "Former user") : null,
    note: row.note,
    cancelReason: row.cancelReason,
    sourceType: row.sourceType,
    link,
    canComplete: owns && row.status === "open" && !SYSTEM_COMPLETED_SOURCES.has(row.sourceType),
  };
};

/** Overdue first, then by due date (no date last), then title. */
export const compareTasks = (a: TaskView, b: TaskView): number => {
  if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate === null) return 1;
    if (b.dueDate === null) return -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  return a.title.localeCompare(b.title);
};

// "My tasks" (spec 46, TSK-006): every module-generated task the caller owns — named, in a pool they belong to, or
// their own as a joiner — overdue first. Ownership opens the task only (title, subject's name and code, due date),
// never the subject's record. Another tenant's or someone else's task id is a 404.
import type { TaskListResponse, TaskView } from "@hrms/shared";
import { writeAudit } from "../../lib/audit.js";
import { todayInTimeZone } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { compareTasks, loadTaskNames, ownedBy, SYSTEM_COMPLETED_SOURCES, TASK_VIEW_SELECT, toTaskView, type TaskViewer } from "../../lib/tasks/tasks.js";
import { tenantTransaction } from "../../lib/tenant-scope.js";
import { JOINING_FORM_TASK_SOURCE } from "./joining-items.js";

export type TaskContext = { tenantId: string; userId: string; employeeId: string | null };

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Task not found");
const linkFor = (sourceType: string): string | null => (sourceType === JOINING_FORM_TASK_SOURCE ? "/ess/joining" : null);
const viewerOf = (ctx: TaskContext): TaskViewer => ({ userId: ctx.userId, employeeId: ctx.employeeId });

export const listMyTasks = async (status: "open" | "done" | "all", ctx: TaskContext): Promise<TaskListResponse> =>
  tenantTransaction(async (tx) => {
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { timezone: true } });
    const today = todayInTimeZone(tenant.timezone);
    const rows = await tx.task.findMany({
      where: { ...ownedBy(viewerOf(ctx)), status: status === "all" ? { in: ["open", "done"] } : status },
      select: TASK_VIEW_SELECT,
      orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }],
      take: 500,
    });
    const names = await loadTaskNames(tx, rows);
    const items: TaskView[] = rows.map((row) => toTaskView(row, names, today, viewerOf(ctx), linkFor(row.sourceType))).sort(compareTasks);
    return { items, today };
  });

/** Marks an owned, open task done with an optional note. A pool task leaves every member's list at once. */
export const completeTask = async (id: string, note: string | null, ctx: TaskContext): Promise<TaskView> =>
  tenantTransaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Task" WHERE "id" = ${id} FOR UPDATE`;
    if (rows.length === 0) throw notFound();
    const task = await tx.task.findFirst({ where: { id, ...ownedBy(viewerOf(ctx)) }, select: TASK_VIEW_SELECT });
    if (!task) throw notFound();
    if (SYSTEM_COMPLETED_SOURCES.has(task.sourceType)) {
      throw new AppError(409, "CONFLICT", "This task closes when you send the item on your joining form.");
    }
    if (task.status !== "open") throw new AppError(409, "CONFLICT", `This task is already ${task.status === "done" ? "done" : "cancelled"}.`);

    const updated = await tx.task.update({
      where: { id },
      data: { status: "done", completedAt: new Date(), completedBy: ctx.userId, note },
      select: TASK_VIEW_SELECT,
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "task.complete",
      recordType: "Task",
      recordId: id,
      diff: { status: { from: "open", to: "done" }, ...(note ? { note: { from: null, to: note } } : {}) },
    });
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { timezone: true } });
    return toTaskView(updated, await loadTaskNames(tx, [updated]), todayInTimeZone(tenant.timezone), viewerOf(ctx), linkFor(updated.sourceType));
  });

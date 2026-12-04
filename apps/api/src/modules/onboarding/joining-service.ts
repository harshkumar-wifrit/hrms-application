// Joinings (spec 46): opened when an employee is added with a joining date after today; verified item by item (ONB-001);
// confirmed by HR, which creates the onboarding task bundle (AU-07); or cancelled as a no-show. All with
// `onboarding:manage`, reaching the joiner through its scope — another tenant's or an out-of-scope joiner is a 404.
//
// Every operation is one transaction that locks the joining row first, so two HR users confirming at once create one
// bundle, and a confirmation racing a cancellation cannot leave both done.
import {
  employmentEventInputSchema,
  JOINING_SECTION_LABELS,
  isJoiningSectionKey,
  type JoinerDetailResponse,
  type JoinerListItem,
  type JoinerListResponse,
  type JoiningRescheduleInput,
  type JoiningStatus,
  type ProbationEndDateInput,
} from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { canReachEmployee, resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import type { Access } from "../../lib/access/rbac.js";
import { writeAudit } from "../../lib/audit.js";
import { addDaysToIso, dateOfIso, isoDateOf, todayInTimeZone } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { notify } from "../../lib/notify/notify.js";
import { cancelOpenTasks, createTaskBundle, createTasks, loadTaskNames, TASK_VIEW_SELECT, toTaskView, compareTasks, type NewTask } from "../../lib/tasks/tasks.js";
import { tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { recordEmploymentEventInTransaction } from "../core-hr/employment-history-service.js";
import { joiningDateOf } from "../../lib/onboarding/joining-access.js";
import {
  formClosesOn,
  itemsWithData,
  joiningCatalogue,
  JOINING_FORM_TASK_SOURCE,
  ONBOARDING_TASK_SOURCE,
  toItemViews,
  verifyPermissionsOf,
} from "./joining-items.js";
import { onboardingManagerUserIds, resolveOwner, type JoinerPlacement } from "./owners.js";
import { applyProbationOnDayOne } from "./probation.js";
import { itemDates, previewFor, resolveTemplateFor } from "./template-service.js";

type Tx = TenantTransactionClient;
export type JoiningContext = { tenantId: string; actorUserId: string; access: Access };

export const TASK_ASSIGNED_NOTIFICATION = "NT-19";
export const ITEM_RETURNED_NOTIFICATION = "NT-19-RETURNED";

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Joining not found");
const formatDay = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const tenantToday = async (tx: Pick<Tx, "tenant">, tenantId: string): Promise<{ today: string; joiningFormDays: number }> => {
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true, joiningFormDays: true } });
  return { today: todayInTimeZone(tenant.timezone), joiningFormDays: tenant.joiningFormDays };
};

// ─── Opening (called by the employee create paths) ───────────────────────────────────────────────

/**
 * Opens a joining for an employee just created with a joining date after today, inside the creating transaction:
 * the pending `EmployeeJoining` and one task per joining-form item owned by the joiner (TSK-006 "document requests").
 * Nothing for a joining date of today or earlier — that employee has joined. Idempotent.
 */
export const openJoiningIfFuture = async (
  tx: Tx,
  params: { tenantId: string; employeeId: string; joiningDate: string; actorUserId: string },
): Promise<boolean> => {
  // Earlier than yesterday in UTC is in the past in every time zone: no clock read needed for the common case.
  if (params.joiningDate < addDaysToIso(isoDateOf(new Date()), -1)) return false;
  const { today } = await tenantToday(tx, params.tenantId);
  if (params.joiningDate <= today) return false;
  const existing = await tx.employeeJoining.findUnique({ where: { employeeId: params.employeeId }, select: { id: true } });
  if (existing) return false;

  const joining = await tx.employeeJoining.create({ data: { tenantId: params.tenantId, employeeId: params.employeeId, createdBy: params.actorUserId } });
  const catalogue = await joiningCatalogue(tx);
  await createTasks(
    tx,
    { tenantId: params.tenantId, sourceType: JOINING_FORM_TASK_SOURCE, sourceId: joining.id, subjectEmployeeId: params.employeeId, actorUserId: params.actorUserId },
    catalogue.map((item) => ({
      itemKey: item.key,
      title: item.kind === "document" ? `Upload ${item.label}` : `Fill in ${item.label.toLowerCase()}`,
      description: "Part of your joining form.",
      owner: { type: "joiner" },
      dueDate: params.joiningDate,
    })),
  );
  await writeAudit(tx, {
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    action: "joining.open",
    recordType: "Employee",
    recordId: params.employeeId,
    diff: { joiningDate: { from: null, to: params.joiningDate }, formItems: { from: null, to: catalogue.length } },
  });
  return true;
};

// ─── Shared reads ────────────────────────────────────────────────────────────────────────────────

/** Locks and returns the joining of an employee the caller's `onboarding:manage` reaches; 404 otherwise. */
const lockJoining = async (tx: Tx, ctx: JoiningContext, employeeId: string) => {
  if (!(await canReachEmployee(tx, ctx.access, "onboarding:manage", employeeId))) throw notFound();
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "EmployeeJoining" WHERE "employeeId" = ${employeeId} FOR UPDATE`;
  if (rows.length === 0) throw notFound();
  return tx.employeeJoining.findUniqueOrThrow({ where: { employeeId } });
};

const placementOf = async (tx: Tx, employeeId: string): Promise<JoinerPlacement & { name: string; code: string; joinedAtColumn: string }> => {
  const employee = await tx.employee.findUniqueOrThrow({
    where: { id: employeeId },
    select: { id: true, tenantId: true, name: true, code: true, legalEntityId: true, branchId: true, departmentId: true, designationId: true, joinedAt: true },
  });
  return { ...employee, joinedAtColumn: isoDateOf(employee.joinedAt) };
};

/** The authoritative joining date (the `join` event, decision 46-2); the column only when no event exists. */
const joiningDateFor = async (tx: Tx, employeeId: string, fallback: string): Promise<string> => (await joiningDateOf(tx, employeeId)) ?? fallback;

/** Notifies each owner of each new task once (NT-19, assignment). A joiner task goes to the joiner's own login. */
const notifyAssigned = async (tx: Tx, tenantId: string, taskIds: readonly string[], joinerName: string, joinerUserId: string | null): Promise<void> => {
  if (taskIds.length === 0) return;
  const tasks = await tx.task.findMany({ where: { id: { in: [...taskIds] } }, select: { title: true, ownerType: true, ownerUserIds: true, dueDate: true } });
  for (const task of tasks) {
    const recipients = task.ownerType === "joiner" ? (joinerUserId ? [joinerUserId] : []) : task.ownerUserIds;
    if (recipients.length === 0) continue;
    await notify(tx, {
      tenantId,
      type: TASK_ASSIGNED_NOTIFICATION,
      recipients,
      data: { taskTitle: task.title, employeeName: joinerName, dueDate: task.dueDate ? formatDay(isoDateOf(task.dueDate)) : "no set date" },
      link: task.ownerType === "joiner" ? "/ess/joining" : "/tasks",
    });
  }
};

// ─── Day one ─────────────────────────────────────────────────────────────────────────────────────

/** W-4 step 6 for a confirmed joining whose date has come: the probation end date. Once per joining. */
export const applyDayOneIfDue = async (
  tx: Tx,
  joining: { id: string; employeeId: string; status: JoiningStatus; dayOneAppliedAt: Date | null },
  params: { tenantId: string; joiningDate: string; today: string; actorUserId: string },
): Promise<boolean> => {
  if (joining.status !== "confirmed" || joining.dayOneAppliedAt !== null || params.joiningDate > params.today) return false;
  const claimed = await tx.employeeJoining.updateMany({ where: { id: joining.id, dayOneAppliedAt: null }, data: { dayOneAppliedAt: new Date() } });
  if (claimed.count === 0) return false;
  await applyProbationOnDayOne(tx, { tenantId: params.tenantId, employeeId: joining.employeeId, joiningDate: params.joiningDate, actorUserId: params.actorUserId });
  return true;
};

// ─── Confirm (AU-07) ─────────────────────────────────────────────────────────────────────────────

/**
 * Confirms a pending joining: resolves the most specific template, its owners (as of the joining date) and due dates,
 * creates the bundle, notifies each owner, and — if the joining date has come — runs day one. A second confirmation
 * finds the joining confirmed and returns it unchanged (idempotent: one bundle, one set of notices).
 */
export const confirmJoining = async (employeeId: string, ctx: JoiningContext): Promise<JoinerDetailResponse> => {
  await tenantTransaction(async (tx) => {
    const joining = await lockJoining(tx, ctx, employeeId);
    if (joining.status === "confirmed") return;
    if (joining.status === "cancelled") throw new AppError(409, "CONFLICT", "This joining was cancelled and cannot be confirmed.");

    const joiner = await placementOf(tx, employeeId);
    const joiningDate = await joiningDateFor(tx, employeeId, joiner.joinedAtColumn);
    const { today } = await tenantToday(tx, ctx.tenantId);
    const template = await resolveTemplateFor(tx, { legalEntityId: joiner.legalEntityId, departmentId: joiner.departmentId, designationId: joiner.designationId });

    let hr: string[] | null = null;
    const hrFallback = async (): Promise<string[]> => (hr ??= await onboardingManagerUserIds(tx, ctx.tenantId, employeeId));
    const tasks: NewTask[] = [];
    for (const item of template?.items ?? []) {
      tasks.push({
        itemKey: item.key,
        title: item.title,
        description: item.description,
        owner: await resolveOwner(tx, item.owner, joiner, joiningDate, hrFallback),
        dueDate: itemDates(item, joiningDate).dueDate,
        reminderLeadDays: item.reminderLeadDays,
      });
    }
    const bundle = await createTaskBundle(
      tx,
      {
        tenantId: ctx.tenantId,
        sourceType: ONBOARDING_TASK_SOURCE,
        sourceId: joining.id,
        subjectEmployeeId: employeeId,
        actorUserId: ctx.actorUserId,
        title: `Onboarding · ${joiner.name}`,
        templateVersionId: template?.versionId ?? null,
      },
      tasks,
    );
    const confirmed = await tx.employeeJoining.update({
      where: { id: joining.id },
      data: { status: "confirmed", confirmedAt: new Date(), confirmedBy: ctx.actorUserId, templateVersionId: template?.versionId ?? null },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "joining.confirm",
      recordType: "Employee",
      recordId: employeeId,
      diff: {
        status: { from: joining.status, to: "confirmed" },
        joiningDate: { from: null, to: joiningDate },
        template: { from: null, to: template ? `${template.name} v${template.version}` : null },
        taskCount: { from: null, to: bundle.taskIds.length },
      },
    });
    const joinerUser = await tx.user.findFirst({ where: { employeeId, status: { not: "disabled" } }, select: { id: true } });
    await notifyAssigned(tx, ctx.tenantId, bundle.taskIds, joiner.name, joinerUser?.id ?? null);
    await applyDayOneIfDue(tx, confirmed, { tenantId: ctx.tenantId, joiningDate, today, actorUserId: ctx.actorUserId });
  });
  return getJoiner(employeeId, ctx);
};

// ─── Cancel ──────────────────────────────────────────────────────────────────────────────────────

/** Confirmed and the joining date has come: the joiner has joined, so the joining can no longer be cancelled. */
export const hasJoined = (status: JoiningStatus, joiningDate: string, today: string): boolean => status === "confirmed" && joiningDate <= today;

/**
 * A no-show (AU-07 "cancels cleanly"): every open task of the joining is cancelled, the bank account the joiner entered
 * is withdrawn, the employee is closed with an `exit` event on the joining date ("did not join"), and their login is
 * disabled with its sessions revoked — all in one transaction. Nothing is deleted. Cancelling twice changes nothing.
 */
export const cancelJoining = async (employeeId: string, reason: string, ctx: JoiningContext): Promise<JoinerDetailResponse> => {
  const writable = await resolveVisibleEmployeeIds(ctx.access, "employee:write");
  await tenantTransaction(async (tx) => {
    const joining = await lockJoining(tx, ctx, employeeId);
    if (joining.status === "cancelled") return;
    if (writable && !writable.includes(employeeId)) {
      throw new AppError(403, "FORBIDDEN", "Cancelling a joining closes the employee record, which needs permission to edit it");
    }
    const joiner = await placementOf(tx, employeeId);
    const joiningDate = await joiningDateFor(tx, employeeId, joiner.joinedAtColumn);
    // A confirmed joining whose date has come is a person who joined: they leave through an exit, never "did not join".
    if (hasJoined(joining.status, joiningDate, (await tenantToday(tx, ctx.tenantId)).today)) {
      throw new AppError(409, "CONFLICT", "This person has joined. Record an exit instead of cancelling the joining.");
    }
    const fullReason = `Did not join: ${reason}`;

    const cancelledTasks = await cancelOpenTasks(
      tx,
      { subjectEmployeeId: employeeId, sourceId: joining.id, sourceType: { in: [ONBOARDING_TASK_SOURCE, JOINING_FORM_TASK_SOURCE] } },
      { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId, reason: fullReason, recordType: "Employee", recordId: employeeId },
    );

    const pendingBank = await tx.joiningFormItem.findMany({ where: { joiningId: joining.id, pendingBankAccountId: { not: null } }, select: { pendingBankAccountId: true } });
    const pendingIds = pendingBank.map((row) => row.pendingBankAccountId!);
    if (pendingIds.length) await tx.bankAccount.updateMany({ where: { id: { in: pendingIds }, employeeId, status: "pending" }, data: { status: "withdrawn" } });

    const employee = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { status: true } });
    if (employee.status !== "exited") {
      // The exit is on the joining date (never before the joinedAt column, which spec 35 checks against).
      const exitDate = joiningDate > joiner.joinedAtColumn ? joiningDate : joiner.joinedAtColumn;
      await recordEmploymentEventInTransaction(
        tx,
        employeeId,
        employmentEventInputSchema.parse({ type: "exit", effectiveDate: exitDate, reason: fullReason, changes: {}, applyFromNextOpenPeriod: true }),
        ctx,
        writable,
      );
    }

    const user = await tx.user.findFirst({ where: { employeeId }, select: { id: true, status: true } });
    if (user && user.status !== "disabled") {
      await tx.user.update({ where: { id: user.id }, data: { status: "disabled" } });
      await tx.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
      await writeAudit(tx, {
        tenantId: ctx.tenantId,
        actorUserId: ctx.actorUserId,
        action: "user.disable",
        recordType: "User",
        recordId: user.id,
        diff: { status: { from: user.status, to: "disabled" } },
        reason: fullReason,
      });
    }

    await tx.employeeJoining.update({
      where: { id: joining.id },
      data: { status: "cancelled", cancelledAt: new Date(), cancelledBy: ctx.actorUserId, cancelReason: reason },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "joining.cancel",
      recordType: "Employee",
      recordId: employeeId,
      diff: {
        status: { from: joining.status, to: "cancelled" },
        cancelledTasks: { from: null, to: cancelledTasks },
        withdrawnBankAccounts: { from: null, to: pendingIds.length },
      },
      reason,
    });
  });
  return getJoiner(employeeId, ctx);
};

// ─── Reschedule (spec 46 §7, decision 46-21) ─────────────────────────────────────────────────────

/** NT-19-RESCHEDULED: a joining moved to a new date — to the joiner, and to each owner of an open task. */
export const RESCHEDULED_NOTIFICATION = "NT-19-RESCHEDULED";

const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Moves a joining that has not happened yet to a new date, on the same employee, user and email (no duplicate records).
 *   - Allowed while the joining is pending, or confirmed with its date still ahead and day one not yet applied. Refused
 *     once the person has joined (use a job change or an exit) and for a cancelled joining.
 *   - The new date must be after today: a date reached today or earlier is a confirmation, not a reschedule.
 *   - A non-join employment event dated before the new date refuses it (the history must not precede the joining).
 * One transaction: a correcting `join` event (events are never edited; the latest RECORDED join is the joining date),
 * `Employee.joinedAt`, the primary reporting line that started on the old date, the due dates of every open task of the
 * joining (shifted by the same number of days, so the template offsets hold; reminder and overdue markers cleared so the
 * daily scan re-arms them), audit, and NT-19-RESCHEDULED. Completed tasks and their history are not touched.
 */
export const rescheduleJoining = async (employeeId: string, input: JoiningRescheduleInput, ctx: JoiningContext): Promise<JoinerDetailResponse> => {
  const writable = await resolveVisibleEmployeeIds(ctx.access, "employee:write");
  await tenantTransaction(async (tx) => {
    const joining = await lockJoining(tx, ctx, employeeId);
    if (writable && !writable.includes(employeeId)) {
      throw new AppError(403, "FORBIDDEN", "Moving a joining date changes the employee record, which needs permission to edit it");
    }
    if (joining.status === "cancelled") throw new AppError(409, "CONFLICT", "This joining was cancelled and cannot be moved.");
    const joiner = await placementOf(tx, employeeId);
    const { today } = await tenantToday(tx, ctx.tenantId);
    const fromDate = await joiningDateFor(tx, employeeId, joiner.joinedAtColumn);
    if (hasJoined(joining.status, fromDate, today) || joining.dayOneAppliedAt !== null) {
      throw new AppError(409, "CONFLICT", "This person has joined. Use a job change or an exit instead of moving the joining date.");
    }
    if (input.joiningDate <= today) {
      throw new AppError(400, "VALIDATION_ERROR", "The new joining date must be after today. To join today or earlier, confirm the joining instead.", "joiningDate");
    }
    if (input.joiningDate === fromDate) throw new AppError(409, "CONFLICT", "The joining is already on that date.");
    const earlierHistory = await tx.employmentEvent.count({
      where: { employeeId, type: { not: "join" }, effectiveDate: { lt: dateOfIso(input.joiningDate) } },
    });
    if (earlierHistory > 0) {
      throw new AppError(409, "CONFLICT", "This person has employment history dated before the new joining date. Correct that history first.", "joiningDate");
    }

    const joinEvent = await tx.employmentEvent.findFirst({
      where: { employeeId, type: "join" },
      orderBy: [{ createdAt: "desc" }, { effectiveDate: "desc" }],
      select: { changes: true },
    });
    if (!joinEvent) throw new AppError(409, "CONFLICT", "This joining has no join event on record to correct.");
    await tx.employmentEvent.create({
      data: {
        tenantId: ctx.tenantId,
        employeeId,
        type: "join",
        effectiveDate: dateOfIso(input.joiningDate),
        changes: joinEvent.changes as Prisma.InputJsonValue,
        reason: `Joining date moved from ${fromDate} to ${input.joiningDate}: ${input.reason}`,
        createdBy: ctx.actorUserId,
        appliedAt: new Date(),
      },
    });
    await tx.employee.update({ where: { id: employeeId }, data: { joinedAt: dateOfIso(input.joiningDate) } });
    await tx.reportingLine.updateMany({
      where: { employeeId, kind: "primary", effectiveFrom: dateOfIso(fromDate) },
      data: { effectiveFrom: dateOfIso(input.joiningDate) },
    });

    const open = await tx.task.findMany({
      where: { sourceId: joining.id, sourceType: { in: [ONBOARDING_TASK_SOURCE, JOINING_FORM_TASK_SOURCE] }, status: "open", dueDate: { not: null } },
      select: { id: true, dueDate: true, ownerType: true, ownerUserIds: true },
    });
    const shift = daysBetween(fromDate, input.joiningDate);
    for (const task of open) {
      await tx.task.update({
        where: { id: task.id },
        data: { dueDate: dateOfIso(addDaysToIso(isoDateOf(task.dueDate!), shift)), reminderSentAt: null, overdueNotifiedAt: null },
      });
    }

    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "joining.reschedule",
      recordType: "Employee",
      recordId: employeeId,
      diff: {
        joiningDate: { from: fromDate, to: input.joiningDate },
        openTasksMoved: { from: null, to: open.length },
      },
      reason: input.reason,
    });

    // Notices: the joiner (their own login, to the joining form) and each named owner of an open task (to My tasks).
    const joinerUser = await tx.user.findFirst({ where: { employeeId, status: { not: "disabled" } }, select: { id: true } });
    const data = { employeeName: joiner.name, joiningDate: formatDay(input.joiningDate) };
    if (joinerUser) {
      await notify(tx, { tenantId: ctx.tenantId, type: RESCHEDULED_NOTIFICATION, recipients: [joinerUser.id], data, link: "/ess/joining" });
    }
    const ownerIds = [...new Set(open.filter((task) => task.ownerType !== "joiner").flatMap((task) => task.ownerUserIds))].filter(
      (id) => id !== joinerUser?.id,
    );
    if (ownerIds.length > 0) {
      await notify(tx, { tenantId: ctx.tenantId, type: RESCHEDULED_NOTIFICATION, recipients: ownerIds, data, link: "/tasks" });
    }
  });
  return getJoiner(employeeId, ctx);
};

// ─── Verify / return a joining-form item (ONB-001) ───────────────────────────────────────────────

const itemLabel = (key: string, catalogue: readonly { key: string; label: string }[]): string =>
  catalogue.find((item) => item.key === key)?.label ?? (isJoiningSectionKey(key) ? JOINING_SECTION_LABELS[key] : "Document");

/** Whether the viewer holds every permission verifying this item needs, over this employee (scope applies to each). */
const mayVerifyItem = async (tx: Tx, access: Access, employeeId: string, itemKey: string): Promise<boolean> => {
  for (const permission of verifyPermissionsOf(itemKey)) {
    if (!(await canReachEmployee(tx, access, permission, employeeId))) return false;
  }
  return true;
};

const assertMayVerify = async (tx: Tx, ctx: JoiningContext, employeeId: string, itemKey: string): Promise<void> => {
  if (!(await mayVerifyItem(tx, ctx.access, employeeId, itemKey))) {
    throw new AppError(403, "FORBIDDEN", "Verifying this item needs its read and field permissions as well as onboarding");
  }
};

const loadSubmittedItem = async (tx: Tx, joiningId: string, itemKey: string) => {
  const item = await tx.joiningFormItem.findUnique({ where: { joiningId_itemKey: { joiningId, itemKey } } });
  if (!item) throw new AppError(409, "CONFLICT", "This item has not been submitted yet.");
  if (item.status !== "submitted") throw new AppError(409, "CONFLICT", `This item is ${item.status.replace("_", " ")}, not waiting for verification.`);
  return item;
};

/** HR verifies a submitted item. A bank account entered on the form becomes the primary only now. */
export const verifyItem = async (employeeId: string, itemKey: string, ctx: JoiningContext): Promise<JoinerDetailResponse> => {
  await tenantTransaction(async (tx) => {
    const joining = await lockJoining(tx, ctx, employeeId);
    if (joining.status === "cancelled") throw new AppError(409, "CONFLICT", "This joining was cancelled.");
    await assertMayVerify(tx, ctx, employeeId, itemKey);
    const item = await loadSubmittedItem(tx, joining.id, itemKey);

    if (itemKey === "bank" && item.pendingBankAccountId) {
      const pending = await tx.bankAccount.findFirst({ where: { id: item.pendingBankAccountId, employeeId, status: "pending" } });
      if (pending) {
        const previous = await tx.bankAccount.findFirst({ where: { employeeId, isPrimary: true, status: "active" } });
        if (previous) await tx.bankAccount.update({ where: { id: previous.id }, data: { isPrimary: false, status: "replaced" } });
        await tx.bankAccount.update({ where: { id: pending.id }, data: { isPrimary: true, status: "active" } });
        await writeAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.actorUserId,
          action: "bank_account.create",
          recordType: "Employee",
          recordId: employeeId,
          diff: {
            accountNumber: { from: null, to: "[protected]", changed: true },
            accountLast4: { from: previous?.accountLast4 ?? null, to: pending.accountLast4 },
            bankName: { from: previous?.bankName ?? null, to: pending.bankName },
            source: { from: null, to: "joining form (verified)" },
          },
        });
      }
    }
    await tx.joiningFormItem.update({
      where: { id: item.id },
      data: { status: "verified", verifiedAt: new Date(), verifiedBy: ctx.actorUserId, pendingBankAccountId: null },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "joining.item_verify",
      recordType: "Employee",
      recordId: employeeId,
      diff: { item: { from: null, to: itemKey }, status: { from: "submitted", to: "verified" } },
    });
  });
  return getJoiner(employeeId, ctx);
};

/** HR returns a submitted item with a reason: the joiner's task reopens and they are told (NT-19-RETURNED, no reason in it). */
export const returnItem = async (employeeId: string, itemKey: string, reason: string, ctx: JoiningContext): Promise<JoinerDetailResponse> => {
  await tenantTransaction(async (tx) => {
    const joining = await lockJoining(tx, ctx, employeeId);
    if (joining.status === "cancelled") throw new AppError(409, "CONFLICT", "This joining was cancelled.");
    await assertMayVerify(tx, ctx, employeeId, itemKey);
    const item = await loadSubmittedItem(tx, joining.id, itemKey);
    await tx.joiningFormItem.update({
      where: { id: item.id },
      data: { status: "returned", returnedAt: new Date(), returnedBy: ctx.actorUserId, returnReason: reason },
    });
    await tx.task.updateMany({
      where: { sourceType: JOINING_FORM_TASK_SOURCE, sourceId: joining.id, itemKey, status: { in: ["done", "open"] } },
      data: { status: "open", completedAt: null, completedBy: null, note: null, reminderSentAt: null, overdueNotifiedAt: null },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "joining.item_return",
      recordType: "Employee",
      recordId: employeeId,
      diff: { item: { from: null, to: itemKey }, status: { from: "submitted", to: "returned" } },
      reason,
    });
    const user = await tx.user.findFirst({ where: { employeeId, status: { not: "disabled" } }, select: { id: true } });
    if (user) {
      const catalogue = await joiningCatalogue(tx);
      await notify(tx, { tenantId: ctx.tenantId, type: ITEM_RETURNED_NOTIFICATION, recipients: [user.id], data: { sectionName: itemLabel(itemKey, catalogue) }, link: "/ess/joining" });
    }
  });
  return getJoiner(employeeId, ctx);
};

// ─── Probation end date typed by HR ──────────────────────────────────────────────────────────────

/** HR types (or clears) the probation end date. A typed date is kept over the policy on day one. */
export const setProbationEndDate = async (employeeId: string, input: ProbationEndDateInput, ctx: JoiningContext): Promise<JoinerDetailResponse> => {
  await tenantTransaction(async (tx) => {
    const joining = await lockJoining(tx, ctx, employeeId);
    if (!(await canReachEmployee(tx, ctx.access, "employee:write", employeeId))) {
      throw new AppError(403, "FORBIDDEN", "Changing the probation end date needs permission to edit the employee");
    }
    const employee = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { probationEndDate: true, probationEndDateManual: true } });
    const before = employee.probationEndDate ? isoDateOf(employee.probationEndDate) : null;
    await tx.employee.update({
      where: { id: employeeId },
      data: { probationEndDate: input.probationEndDate ? dateOfIso(input.probationEndDate) : null, probationEndDateManual: input.probationEndDate !== null },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      action: "employee.probation_set",
      recordType: "Employee",
      recordId: employeeId,
      diff: { probationEndDate: { from: before, to: input.probationEndDate }, manual: { from: employee.probationEndDateManual, to: input.probationEndDate !== null } },
      reason: input.reason,
    });
    // Cleared after day one: the policy applies again straight away.
    if (input.probationEndDate === null && joining.dayOneAppliedAt) {
      const joiningDate = await joiningDateFor(tx, employeeId, isoDateOf((await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { joinedAt: true } })).joinedAt));
      await applyProbationOnDayOne(tx, { tenantId: ctx.tenantId, employeeId, joiningDate, actorUserId: ctx.actorUserId });
    }
  });
  return getJoiner(employeeId, ctx);
};

// ─── Lists and detail ────────────────────────────────────────────────────────────────────────────

const LIST_SELECT = {
  id: true,
  employeeId: true,
  status: true,
  cancelReason: true,
  dayOneAppliedAt: true,
  employee: {
    select: {
      id: true,
      name: true,
      code: true,
      joinedAt: true,
      probationEndDate: true,
      probationEndDateManual: true,
      department: { select: { name: true } },
      designation: { select: { name: true } },
    },
  },
  formItems: { select: { itemKey: true, status: true, submittedAt: true, verifiedAt: true, returnedAt: true, returnReason: true, pendingBankAccountId: true } },
} as const satisfies Prisma.EmployeeJoiningSelect;
type ListRow = Prisma.EmployeeJoiningGetPayload<{ select: typeof LIST_SELECT }>;

const joinDates = async (tx: Tx, employeeIds: readonly string[]): Promise<Map<string, string>> => {
  const events = await tx.employmentEvent.findMany({
    where: { employeeId: { in: [...employeeIds] }, type: "join" },
    orderBy: [{ createdAt: "asc" }, { effectiveDate: "asc" }],
    select: { employeeId: true, effectiveDate: true },
  });
  // Ascending by recording, so the latest recorded join wins (the same rule as joiningDateOf, decision 46-21).
  return new Map(events.map((event) => [event.employeeId, isoDateOf(event.effectiveDate)]));
};

const toListItem = (
  row: ListRow,
  joiningDate: string,
  catalogueSize: number,
  tasks: { done: number; total: number; overdue: number },
): JoinerListItem => ({
  employeeId: row.employee.id,
  name: row.employee.name,
  code: row.employee.code,
  department: row.employee.department?.name ?? null,
  designation: row.employee.designation?.name ?? null,
  joiningDate,
  status: row.status,
  formVerified: row.formItems.filter((item) => item.status === "verified").length,
  formTotal: catalogueSize,
  formSubmitted: row.formItems.filter((item) => item.status === "submitted").length,
  tasksDone: tasks.done,
  tasksTotal: tasks.total,
  tasksOverdue: tasks.overdue,
});

const bundleCounts = async (tx: Tx, joiningIds: readonly string[], today: string) => {
  const tasks = await tx.task.findMany({
    where: { sourceType: ONBOARDING_TASK_SOURCE, sourceId: { in: [...joiningIds] } },
    select: { sourceId: true, status: true, dueDate: true },
  });
  const counts = new Map<string, { done: number; total: number; overdue: number }>();
  for (const task of tasks) {
    const entry = counts.get(task.sourceId) ?? { done: 0, total: 0, overdue: 0 };
    if (task.status !== "cancelled") entry.total += 1;
    if (task.status === "done") entry.done += 1;
    if (task.status === "open" && task.dueDate && isoDateOf(task.dueDate) < today) entry.overdue += 1;
    counts.set(task.sourceId, entry);
  }
  return counts;
};

export const listJoiners = async (status: JoiningStatus | "all", ctx: JoiningContext): Promise<JoinerListResponse> => {
  const visible = await resolveVisibleEmployeeIds(ctx.access, "onboarding:manage");
  return tenantTransaction(async (tx) => {
    const { today } = await tenantToday(tx, ctx.tenantId);
    const rows = await tx.employeeJoining.findMany({
      where: { ...(status === "all" ? {} : { status }), ...(visible ? { employeeId: { in: visible } } : {}) },
      select: LIST_SELECT,
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    const dates = await joinDates(tx, rows.map((row) => row.employeeId));
    const catalogue = await joiningCatalogue(tx);
    const counts = await bundleCounts(tx, rows.map((row) => row.id), today);
    const items = rows
      .map((row) => toListItem(row, dates.get(row.employeeId) ?? isoDateOf(row.employee.joinedAt), catalogue.length, counts.get(row.id) ?? { done: 0, total: 0, overdue: 0 }))
      .sort((a, b) => a.joiningDate.localeCompare(b.joiningDate) || a.name.localeCompare(b.name));
    return { items, today };
  });
};

export const getJoiner = async (employeeId: string, ctx: JoiningContext): Promise<JoinerDetailResponse> =>
  tenantTransaction(async (tx) => {
    if (!(await canReachEmployee(tx, ctx.access, "onboarding:manage", employeeId))) throw notFound();
    const row = await tx.employeeJoining.findUnique({ where: { employeeId }, select: LIST_SELECT });
    if (!row) throw notFound();
    const { today, joiningFormDays } = await tenantToday(tx, ctx.tenantId);
    const joiningDate = (await joinDates(tx, [employeeId])).get(employeeId) ?? isoDateOf(row.employee.joinedAt);
    const catalogue = await joiningCatalogue(tx);
    const counts = (await bundleCounts(tx, [row.id], today)).get(row.id) ?? { done: 0, total: 0, overdue: 0 };

    const pendingBank = row.formItems.find((item) => item.itemKey === "bank")?.pendingBankAccountId ?? null;
    const present = await itemsWithData(tx, employeeId, pendingBank);
    const views = toItemViews(catalogue, row.formItems, present);
    for (const view of views) {
      view.canVerify = view.status === "submitted" && row.status !== "cancelled" && (await mayVerifyItem(tx, ctx.access, employeeId, view.key));
    }

    const bundleRow = await tx.taskBundle.findFirst({ where: { sourceType: ONBOARDING_TASK_SOURCE, sourceId: row.id } });
    let bundle: JoinerDetailResponse["bundle"] = null;
    if (bundleRow) {
      const taskRows = await tx.task.findMany({ where: { bundleId: bundleRow.id }, select: TASK_VIEW_SELECT });
      const names = await loadTaskNames(tx, taskRows);
      const version = bundleRow.templateVersionId
        ? await tx.onboardingTemplateVersion.findUnique({ where: { id: bundleRow.templateVersionId }, select: { version: true, template: { select: { name: true } } } })
        : null;
      bundle = {
        id: bundleRow.id,
        title: bundleRow.title,
        templateName: version?.template.name ?? null,
        templateVersion: version?.version ?? null,
        tasks: taskRows.map((task) => toTaskView(task, names, today, null, null)).sort(compareTasks),
      };
    }

    let preview: JoinerDetailResponse["preview"] = null;
    if (row.status === "pending") {
      const employee = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { legalEntityId: true, departmentId: true, designationId: true } });
      const template = await resolveTemplateFor(tx, { legalEntityId: employee.legalEntityId, departmentId: employee.departmentId, designationId: employee.designationId });
      preview = template ? await previewFor(tx, template, template.items, joiningDate, template.name) : { template: null, tasks: [] };
    }

    const actions: string[] = [];
    if (row.status === "pending" && joiningDate <= today) actions.push("The joining date has passed. Confirm or cancel the joining — until then the joiner can use only their joining form.");
    if (row.status === "pending" && preview && preview.template === null) actions.push("No onboarding template matches this joiner. Confirming creates no tasks.");
    if (row.status === "confirmed" && row.dayOneAppliedAt && !row.employee.probationEndDate) {
      actions.push("No probation policy applies to this joiner. Type the probation end date if there is one.");
    }
    const submitted = views.filter((view) => view.status === "submitted").length;
    if (submitted > 0) actions.push(`${submitted} joining-form item${submitted === 1 ? " is" : "s are"} waiting for verification.`);

    return {
      joiner: {
        ...toListItem(row, joiningDate, catalogue.length, counts),
        cancelReason: row.cancelReason,
        probationEndDate: row.employee.probationEndDate ? isoDateOf(row.employee.probationEndDate) : null,
        probationEndDateManual: row.employee.probationEndDateManual,
      },
      formClosesOn: formClosesOn(joiningDate, joiningFormDays),
      items: views,
      bundle,
      preview,
      actions,
      canConfirm: row.status === "pending",
      canCancel: row.status !== "cancelled" && !hasJoined(row.status, joiningDate, today),
      canReschedule: row.status !== "cancelled" && !hasJoined(row.status, joiningDate, today) && row.dayOneAppliedAt === null,
    };
  });

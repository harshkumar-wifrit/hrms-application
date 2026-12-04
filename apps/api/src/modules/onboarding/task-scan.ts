// The daily onboarding scan (spec 46), one per tenant at 00:25 on its own clock (`onboarding.task-scan`):
//   1. day one — every confirmed joining whose date has come gets its probation end date (W-4 step 6), once;
//   2. reminders — an open task reaching its lead time notifies its owners (NT-19-DUE), once per task;
//   3. overdue — an open task past its due date notifies its owners and HR (NT-19-OVERDUE), once per task.
// Each notice is claimed by setting `reminderSentAt` / `overdueNotifiedAt` with a conditional update inside the same
// transaction as the notice, so a rerun (or two workers at once) sends nothing twice. One transaction per task: a
// failure on one never undoes another's notice.
import { SYSTEM_ACTOR } from "../../lib/audit.js";
import { addDaysToIso, dateOfIso, isoDateOf, todayInTimeZone } from "../../lib/dates.js";
import { joiningDateOf } from "../../lib/onboarding/joining-access.js";
import { notify } from "../../lib/notify/notify.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { applyDayOneIfDue } from "./joining-service.js";
import { onboardingManagerUserIds } from "./owners.js";

export { ONBOARDING_TASK_SCAN_JOB_TYPE, onboardingTaskScanSchedule } from "./onboarding-schedules.js";
export const TASK_DUE_NOTIFICATION = "NT-19-DUE";
export const TASK_OVERDUE_NOTIFICATION = "NT-19-OVERDUE";

const formatDay = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

type Tx = TenantTransactionClient;

const ownersOf = async (tx: Tx, task: { ownerType: string; ownerUserIds: string[]; subjectEmployeeId: string }): Promise<string[]> => {
  if (task.ownerType !== "joiner") return task.ownerUserIds;
  const user = await tx.user.findFirst({ where: { employeeId: task.subjectEmployeeId, status: { not: "disabled" } }, select: { id: true } });
  return user ? [user.id] : [];
};

export type ScanResult = { dayOne: number; reminders: number; overdue: number };

export const runOnboardingTaskScan = async (now: Date = new Date()): Promise<ScanResult> => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("runOnboardingTaskScan runs inside a tenant context (the job runner sets it)");
  const tenant = await tenantPrisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
  const today = todayInTimeZone(tenant.timezone, now);
  const result: ScanResult = { dayOne: 0, reminders: 0, overdue: 0 };

  // 1. Day one.
  const confirmed = await tenantPrisma.employeeJoining.findMany({ where: { status: "confirmed", dayOneAppliedAt: null }, select: { id: true } });
  for (const { id } of confirmed) {
    const applied = await tenantTransaction(async (tx) => {
      const joining = await tx.employeeJoining.findUniqueOrThrow({ where: { id } });
      const employee = await tx.employee.findUniqueOrThrow({ where: { id: joining.employeeId }, select: { joinedAt: true } });
      const joiningDate = (await joiningDateOf(tx, joining.employeeId)) ?? isoDateOf(employee.joinedAt);
      return applyDayOneIfDue(tx, joining, { tenantId, joiningDate, today, actorUserId: SYSTEM_ACTOR });
    });
    if (applied) result.dayOne += 1;
  }

  // 2. Reminders: due within the lead time, not yet due, not yet reminded.
  const remindable = await tenantPrisma.task.findMany({
    where: { status: "open", reminderSentAt: null, reminderLeadDays: { gt: 0 }, dueDate: { gte: dateOfIso(today) } },
    select: { id: true, dueDate: true, reminderLeadDays: true },
  });
  for (const candidate of remindable) {
    const due = isoDateOf(candidate.dueDate!);
    if (addDaysToIso(due, -candidate.reminderLeadDays) > today) continue;
    const sent = await tenantTransaction(async (tx) => {
      const claimed = await tx.task.updateMany({ where: { id: candidate.id, status: "open", reminderSentAt: null }, data: { reminderSentAt: now } });
      if (claimed.count === 0) return false;
      const task = await tx.task.findUniqueOrThrow({ where: { id: candidate.id }, select: { title: true, ownerType: true, ownerUserIds: true, subjectEmployeeId: true, subject: { select: { name: true } } } });
      const recipients = await ownersOf(tx, task);
      if (recipients.length > 0) {
        await notify(tx, { tenantId, type: TASK_DUE_NOTIFICATION, recipients, data: { taskTitle: task.title, employeeName: task.subject.name, dueDate: formatDay(due) }, link: "/tasks" });
      }
      return true;
    });
    if (sent) result.reminders += 1;
  }

  // 3. Overdue: past the due date, not yet reported. Owners and HR, once.
  const overdue = await tenantPrisma.task.findMany({
    where: { status: "open", overdueNotifiedAt: null, dueDate: { lt: dateOfIso(today) } },
    select: { id: true },
  });
  for (const candidate of overdue) {
    const sent = await tenantTransaction(async (tx) => {
      const claimed = await tx.task.updateMany({ where: { id: candidate.id, status: "open", overdueNotifiedAt: null }, data: { overdueNotifiedAt: now } });
      if (claimed.count === 0) return false;
      const task = await tx.task.findUniqueOrThrow({
        where: { id: candidate.id },
        select: { title: true, dueDate: true, ownerType: true, ownerUserIds: true, subjectEmployeeId: true, subject: { select: { name: true } } },
      });
      const recipients = [...new Set([...(await ownersOf(tx, task)), ...(await onboardingManagerUserIds(tx, tenantId, task.subjectEmployeeId))])];
      if (recipients.length > 0) {
        await notify(tx, {
          tenantId,
          type: TASK_OVERDUE_NOTIFICATION,
          recipients,
          data: { taskTitle: task.title, employeeName: task.subject.name, dueDate: formatDay(isoDateOf(task.dueDate!)) },
          link: "/tasks",
        });
      }
      return true;
    });
    if (sent) result.overdue += 1;
  }
  return result;
};

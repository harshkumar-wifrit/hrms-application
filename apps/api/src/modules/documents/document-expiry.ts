// The daily document expiry scan (spec 36, AU-05; NT-12; PRD §6.4: "a passport expiring in 60 days → HR and the
// employee are notified once, and the item is on the expiry report"). Run by the tenant's `documents.expiry-scan`
// schedule, inside the tenant's context.
//
// For each employee's latest clean document of a type with reminder lead times, every lead time the expiry date has
// come within is "due". A due lead time is recorded in `DocumentReminder` (unique per document and lead time) in the
// same transaction as the notice, and the notice goes out only when something new was recorded — so a re-run, or two
// workers at once, send nothing twice. A document first seen inside several lead times gets one notice, not one each.
import type { FieldGroup } from "@hrms/shared";
import { loadAccess } from "../../lib/access/access.js";
import { daysBetweenIso, isoDateOf, todayInTimeZone } from "../../lib/dates.js";
import { loadActiveFieldGrantGroups } from "../../lib/field-protection/field-protection.js";
import { notify, resolveUsersWithPermission } from "../../lib/notify/notify.js";
import { getTenantContext, tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { sensitiveAccessFor } from "./document-access.js";

export const DOCUMENT_EXPIRING_NOTIFICATION = "NT-12";

/** The lead times due for a document `daysLeft` days from expiry: every one it has come within. Never after expiry. */
export const dueLeadDays = (leadDays: readonly number[], daysLeft: number): number[] =>
  daysLeft < 0 ? [] : leadDays.filter((lead) => daysLeft <= lead);

const DISPLAY_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "28 Dec 2026" — a calendar date, so formatted in UTC whatever the server's zone. */
export const displayDate = (isoDate: string): string => DISPLAY_DATE.format(new Date(`${isoDate}T00:00:00.000Z`));

/** Of the people told, keep those who may see a sensitive type's documents of this employee (field read in full). */
const holdersOfFieldRead = async (tx: TenantTransactionClient, userIds: readonly string[], group: FieldGroup, employeeId: string): Promise<string[]> => {
  const kept: string[] = [];
  for (const userId of userIds) {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, employeeId: true } });
    if (!user) continue;
    const access = await loadAccess(tx, user);
    const sensitive = await sensitiveAccessFor(tx, access, await loadActiveFieldGrantGroups(tx, user.id), employeeId);
    if (sensitive.read.has(group)) kept.push(userId);
  }
  return kept;
};

export type ExpiryScanResult = { documents: number; notified: number };

export const runExpiryScan = async (now: Date = new Date()): Promise<ExpiryScanResult> => {
  const tenantId = getTenantContext()?.tenantId;
  if (!tenantId) throw new Error("The expiry scan must run inside its tenant's context");

  const tenant = await tenantPrisma.tenant.findUnique({ where: { id: tenantId }, select: { timezone: true } });
  const today = todayInTimeZone(tenant?.timezone ?? "UTC", now);

  const types = await tenantPrisma.documentType.findMany({ where: { reminderLeadDays: { isEmpty: false } } });
  if (types.length === 0) return { documents: 0, notified: 0 };
  const typeById = new Map(types.map((type) => [type.id, type]));

  const rows = await tenantPrisma.document.findMany({
    where: { status: "clean", typeId: { in: types.map((type) => type.id) }, employee: { status: "active" } },
    select: { id: true, employeeId: true, typeId: true, expiresOn: true, employee: { select: { name: true, user: { select: { id: true } } } } },
    orderBy: { uploadedAt: "desc" },
  });

  // Only the latest clean document of each type counts: once a renewed one is uploaded, the old one stops reminding.
  const latest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    const key = `${row.employeeId}:${row.typeId}`;
    if (!latest.has(key)) latest.set(key, row);
  }

  let notified = 0;
  for (const row of latest.values()) {
    const type = typeById.get(row.typeId);
    if (!type || !row.expiresOn) continue;
    const expiresOn = isoDateOf(row.expiresOn);
    const daysLeft = daysBetweenIso(today, expiresOn);
    const due = dueLeadDays(type.reminderLeadDays, daysLeft);
    if (due.length === 0) continue;

    const sent = await tenantTransaction(async (tx) => {
      const recorded = await tx.documentReminder.createMany({
        data: due.map((leadDays) => ({ tenantId, documentId: row.id, leadDays })),
        skipDuplicates: true,
      });
      if (recorded.count === 0) return false;

      const sensitiveGroup = (type.sensitiveGroup as FieldGroup | null) ?? null;
      let recipients = await resolveUsersWithPermission(tx, "document:manage");
      if (sensitiveGroup) recipients = await holdersOfFieldRead(tx, recipients, sensitiveGroup, row.employeeId);
      // The employee is told about their own document only when it is one they can see.
      const own = row.employee.user?.id;
      if (own && type.employeeCanView && !sensitiveGroup) recipients = [own, ...recipients];

      await notify(tx, {
        tenantId,
        type: DOCUMENT_EXPIRING_NOTIFICATION,
        recipients,
        data: { documentType: type.name, employeeName: row.employee.name, expiresOn: displayDate(expiresOn), daysLeft },
        link: `/core-hr/employees/${row.employeeId}`,
        visibility: { permission: "document:view", employeeId: row.employeeId },
      });
      return true;
    });
    if (sent) notified += 1;
  }

  return { documents: latest.size, notified };
};

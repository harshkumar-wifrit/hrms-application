// `describeRecord(type)` — the one place that knows how to turn an audit row's `recordType` + `recordId` into a
// name a person can read (spec 28; closes todos item 19). The Audit tab, its filters and the CSV export all
// ask it, so a model added later is registered once here and shows up everywhere instead of in three switches.
//
// To add a record type: `registerRecordType({ type, label, names })` — `names` looks up many ids in ONE query
// through `tenantPrisma` (so another tenant's record can never be named) and leaves out ids that no longer
// exist. `record-registry.test.ts` fails if a `recordType:` written anywhere in the API has no entry, so a new
// audited model cannot be forgotten.
import { requestTypeLabel } from "../../lib/approvals/conditions.js";
import { getPolicyType } from "../../lib/policy/registry.js";
import "../../lib/policy/types/index.js";
import { tenantPrisma } from "../../lib/tenant-scope.js";
import { costCentreLabel } from "../core-hr/employee-audit.js";
import { displayName } from "./user-service.js";

export type RecordDescriptor = {
  /** The `recordType` stored on the audit row. */
  type: string;
  /** What the filter and the "Record" column call it. */
  label: string;
  /** Names for these ids. An id with no row (deleted, or never this tenant's) is simply absent from the map. */
  names: (ids: readonly string[]) => Promise<Map<string, string>>;
};

const registry = new Map<string, RecordDescriptor>();

export const registerRecordType = (descriptor: RecordDescriptor): void => {
  registry.set(descriptor.type, descriptor);
};

export const describeRecord = (type: string): RecordDescriptor | undefined => registry.get(type);

/** Every registered type, label order — what the Audit tab's "Record type" filter offers. */
export const registeredRecordTypes = (): { type: string; label: string }[] =>
  [...registry.values()].map(({ type, label }) => ({ type, label })).sort((a, b) => a.label.localeCompare(b.label));

/** Looks the ids up in one query, or does nothing for an empty list. */
const lookup =
  <Row>(find: (ids: string[]) => Promise<Row[]>, toEntry: (row: Row) => [string, string]) =>
  async (ids: readonly string[]): Promise<Map<string, string>> =>
    ids.length === 0 ? new Map() : new Map((await find([...ids])).map(toEntry));

const byName = (row: { id: string; name: string }): [string, string] => [row.id, row.name];

registerRecordType({
  type: "Employee",
  label: "Employee",
  names: lookup((ids) => tenantPrisma.employee.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }), byName),
});

registerRecordType({
  type: "EmployeeGroup",
  label: "Employee group",
  names: lookup((ids) => tenantPrisma.employeeGroup.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, code: true } }), (row) => [row.id, `${row.name} (${row.code})`]),
});

registerRecordType({
  type: "EmployeeGroupMembership",
  label: "Employee group membership",
  names: lookup(
    (ids) => tenantPrisma.employeeGroupMembership.findMany({ where: { id: { in: ids } }, select: { id: true, employee: { select: { name: true, code: true } }, group: { select: { name: true, code: true } }, effectiveFrom: true } }),
    (row) => [row.id, `${row.employee.name} (${row.employee.code}) · ${row.group.name} (${row.group.code}) from ${row.effectiveFrom.toISOString().slice(0, 10)}`],
  ),
});

registerRecordType({
  type: "ImportBatch",
  label: "Import batch",
  names: async (ids) => new Map(ids.map((id) => [id, `Import ${id}`])),
});

registerRecordType({
  type: "ProfileChange",
  label: "Profile change request",
  names: lookup(
    (ids) => tenantPrisma.profileChange.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, employee: { select: { name: true, code: true } } } }),
    (row) => [row.id, `${row.kind.replaceAll("_", " ")} · ${row.employee.name} (${row.employee.code})`],
  ),
});

registerRecordType({
  type: "Resignation",
  label: "Resignation",
  names: lookup(
    (ids) => tenantPrisma.resignation.findMany({ where: { id: { in: ids } }, select: { id: true, employee: { select: { name: true, code: true } } } }),
    (row) => [row.id, `${row.employee.name} (${row.employee.code})`],
  ),
});

registerRecordType({
  type: "Department",
  label: "Department",
  names: lookup((ids) => tenantPrisma.department.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }), byName),
});

registerRecordType({
  type: "Designation",
  label: "Designation",
  names: lookup((ids) => tenantPrisma.designation.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }), byName),
});

registerRecordType({
  type: "LegalEntity",
  label: "Legal entity",
  names: lookup((ids) => tenantPrisma.legalEntity.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }), byName),
});

registerRecordType({
  type: "Branch",
  label: "Branch",
  names: lookup((ids) => tenantPrisma.branch.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }), byName),
});

registerRecordType({
  type: "CostCentre",
  label: "Cost centre",
  names: lookup(
    (ids) => tenantPrisma.costCentre.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } }),
    (row) => [row.id, costCentreLabel(row)],
  ),
});

registerRecordType({
  type: "User",
  label: "User",
  names: lookup(
    (ids) =>
      tenantPrisma.user.findMany({
        where: { id: { in: ids } },
        select: { id: true, name: true, email: true, employee: { select: { name: true } } },
      }),
    (row) => [row.id, displayName(row)],
  ),
});

registerRecordType({
  type: "RoleDefinition",
  label: "Role",
  names: lookup((ids) => tenantPrisma.roleDefinition.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }), byName),
});

registerRecordType({
  type: "UserRole",
  label: "Role assignment",
  names: lookup(
    (ids) =>
      tenantPrisma.userRole.findMany({
        where: { id: { in: ids } },
        select: { id: true, role: { select: { name: true } }, user: { select: { name: true, email: true, employee: { select: { name: true } } } } },
      }),
    (row) => [row.id, `${displayName(row.user)} · ${row.role.name}`],
  ),
});

// Spec 78: one individual Allow/Deny. Named after its holder and permission, whether active or ended.
registerRecordType({
  type: "UserPermissionOverride",
  label: "Individual permission",
  names: lookup(
    (ids) =>
      tenantPrisma.userPermissionOverride.findMany({
        where: { id: { in: ids } },
        select: { id: true, permission: true, effect: true, user: { select: { name: true, email: true, employee: { select: { name: true } } } } },
      }),
    (row) => [row.id, `${displayName(row.user)} · ${row.effect === "allow" ? "Allow" : "Deny"} ${row.permission}`],
  ),
});

registerRecordType({
  type: "FieldGrant",
  label: "Field access grant",
  names: lookup(
    (ids) =>
      tenantPrisma.fieldGrant.findMany({
        where: { id: { in: ids } },
        select: { id: true, group: true, user: { select: { name: true, email: true, employee: { select: { name: true } } } } },
      }),
    (row) => [row.id, `${displayName(row.user)} · ${row.group}`],
  ),
});

// A delivery is named by what it carried: "NT-01 · Leave request from Asha Rao".
registerRecordType({
  type: "NotificationDelivery",
  label: "Email delivery",
  names: lookup(
    (ids) => tenantPrisma.notificationDelivery.findMany({ where: { id: { in: ids } }, select: { id: true, notification: { select: { type: true, title: true } } } }),
    (row) => [row.id, `${row.notification.type} · ${row.notification.title}`],
  ),
});

// A daily digest (spec 45) is named by whose it is and the day it covers: "Asha Rao · 2026-12-04".
registerRecordType({
  type: "NotificationDigest",
  label: "Daily digest email",
  names: lookup(
    (ids) =>
      tenantPrisma.notificationDigest.findMany({
        where: { id: { in: ids } },
        select: { id: true, localDate: true, user: { select: { name: true, email: true, employee: { select: { name: true } } } } },
      }),
    (row) => [row.id, `${displayName(row.user)} · ${row.localDate}`],
  ),
});

// A preference is recorded by what it is about (`recordId` is a type like NT-06 or a category like security), a template
// override by `<type>:<channel>`; neither has a row to look up, so the id is the name.
registerRecordType({
  type: "NotificationPreference",
  label: "Notification preference",
  names: async (ids) => new Map(ids.map((id) => [id, id])),
});

registerRecordType({
  type: "NotificationTemplateOverride",
  label: "Notification template",
  names: async (ids) => new Map(ids.map((id) => [id, id.replace(":", " · ")])),
});

// A policy version is named by its type and number: "Employee ID format · v2". A discarded draft has no row left, so it is absent.
registerRecordType({
  type: "PolicyVersion",
  label: "Policy version",
  names: lookup(
    (ids) => tenantPrisma.policyVersion.findMany({ where: { id: { in: ids } }, select: { id: true, policyType: true, version: true } }),
    (row) => [row.id, `${getPolicyType(row.policyType)?.label ?? row.policyType} · v${row.version}`],
  ),
});

// The tenant has exactly one company row, and the audit row's recordId is its id.
registerRecordType({
  type: "Tenant",
  label: "Company",
  names: async (ids) => new Map(ids.map((id) => [id, "Company"])),
});

// A field group is its own name — `recordId` is `salary`, `bank`, … (`sensitive.denied` rows).
registerRecordType({
  type: "FieldGroup",
  label: "Protected field group",
  names: async (ids) => new Map(ids.map((id) => [id, id.replaceAll("_", " ")])),
});


// Spec 36: a document is named by its type and file, a type by its name.
registerRecordType({
  type: "Document",
  label: "Document",
  names: lookup(
    (ids) => tenantPrisma.document.findMany({ where: { id: { in: ids } }, select: { id: true, filename: true, type: { select: { name: true } } } }),
    (row) => [row.id, `${row.type.name} · ${row.filename}`],
  ),
});

registerRecordType({
  type: "DocumentType",
  label: "Document type",
  names: lookup((ids) => tenantPrisma.documentType.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }), byName),
});
// Spec 37: a request is named by its type and requester, a chain by its type and version.
registerRecordType({
  type: "ApprovalRequest",
  label: "Approval request",
  names: lookup(
    (ids) =>
      tenantPrisma.approvalRequest.findMany({ where: { id: { in: ids } }, select: { id: true, requestType: true, requester: { select: { name: true } } } }),
    (row) => [row.id, `${requestTypeLabel(row.requestType)} · ${row.requester.name}`],
  ),
});

registerRecordType({
  type: "ApprovalChain",
  label: "Approval chain",
  names: lookup(
    (ids) => tenantPrisma.approvalChain.findMany({ where: { id: { in: ids } }, select: { id: true, requestType: true, version: true } }),
    (row) => [row.id, `${requestTypeLabel(row.requestType)} · version ${row.version}`],
  ),
});

// Spec 46: onboarding templates, task bundles and module tasks.
registerRecordType({
  type: "OnboardingTemplate",
  label: "Onboarding template",
  names: lookup((ids) => tenantPrisma.onboardingTemplate.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }), byName),
});

registerRecordType({
  type: "TaskBundle",
  label: "Task bundle",
  names: lookup((ids) => tenantPrisma.taskBundle.findMany({ where: { id: { in: ids } }, select: { id: true, title: true } }), (row) => [row.id, row.title]),
});

registerRecordType({
  type: "Task",
  label: "Task",
  names: lookup(
    (ids) => tenantPrisma.task.findMany({ where: { id: { in: ids } }, select: { id: true, title: true, subject: { select: { name: true } } } }),
    (row) => [row.id, `${row.title} · ${row.subject.name}`],
  ),
});

// Spec 48: holiday calendars, their holidays and assignments, and optional-holiday picks.
registerRecordType({
  type: "HolidayCalendar",
  label: "Holiday calendar",
  names: lookup(
    (ids) => tenantPrisma.holidayCalendar.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, year: true } }),
    (row) => [row.id, `${row.name} (${row.year})`],
  ),
});

registerRecordType({
  type: "Holiday",
  label: "Holiday",
  names: lookup(
    (ids) => tenantPrisma.holiday.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, date: true } }),
    (row) => [row.id, `${row.name} · ${row.date.toISOString().slice(0, 10)}`],
  ),
});

registerRecordType({
  type: "HolidayCalendarAssignment",
  label: "Holiday calendar assignment",
  names: lookup(
    (ids) =>
      tenantPrisma.holidayCalendarAssignment.findMany({
        where: { id: { in: ids } },
        select: { id: true, calendar: { select: { name: true } }, branch: { select: { name: true } } },
      }),
    (row) => [row.id, `${row.calendar.name} · ${row.branch?.name ?? "Company default"}`],
  ),
});

registerRecordType({
  type: "EmployeeOptionalHoliday",
  label: "Optional holiday pick",
  names: lookup(
    (ids) =>
      tenantPrisma.employeeOptionalHoliday.findMany({
        where: { id: { in: ids } },
        select: { id: true, holidayName: true, date: true, employee: { select: { name: true } } },
      }),
    (row) => [row.id, `${row.holidayName} · ${row.date.toISOString().slice(0, 10)} · ${row.employee.name}`],
  ),
});

// Spec 49: shifts, their versions, rotation patterns, defaults, assignments (one by one and in batches) and one-day changes.
const day = (value: Date): string => value.toISOString().slice(0, 10);

registerRecordType({
  type: "Shift",
  label: "Shift",
  names: lookup(
    (ids) => tenantPrisma.shift.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } }),
    (row) => [row.id, `${row.code} · ${row.name}`],
  ),
});

registerRecordType({
  type: "ShiftVersion",
  label: "Shift version",
  names: lookup(
    (ids) => tenantPrisma.shiftVersion.findMany({ where: { id: { in: ids } }, select: { id: true, effectiveFrom: true, shift: { select: { code: true } } } }),
    (row) => [row.id, `${row.shift.code} from ${day(row.effectiveFrom)}`],
  ),
});

registerRecordType({
  type: "RotationPattern",
  label: "Rotation pattern",
  names: lookup((ids) => tenantPrisma.rotationPattern.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }), byName),
});

registerRecordType({
  type: "ShiftDefault",
  label: "Default shift",
  names: lookup(
    (ids) =>
      tenantPrisma.shiftDefault.findMany({
        where: { id: { in: ids } },
        select: { id: true, effectiveFrom: true, shift: { select: { code: true } }, branch: { select: { name: true } } },
      }),
    (row) => [row.id, `${row.branch?.name ?? "Company default"} · ${row.shift.code} from ${day(row.effectiveFrom)}`],
  ),
});

registerRecordType({
  type: "ShiftAssignment",
  label: "Shift assignment",
  names: lookup(
    (ids) =>
      tenantPrisma.shiftAssignment.findMany({
        where: { id: { in: ids } },
        select: { id: true, effectiveFrom: true, employee: { select: { name: true } }, shift: { select: { code: true } }, rotationPattern: { select: { name: true } } },
      }),
    (row) => [row.id, `${row.employee.name} · ${row.shift?.code ?? row.rotationPattern?.name ?? ""} from ${day(row.effectiveFrom)}`],
  ),
});

// A bulk run is audited once for the whole batch; its id is the batch id on each assignment it created.
registerRecordType({
  type: "ShiftAssignmentBatch",
  label: "Bulk shift assignment",
  names: async (ids) => new Map(ids.map((id) => [id, `Bulk assignment ${id.slice(0, 8)}`])),
});

registerRecordType({
  type: "RosterOverride",
  label: "One-day roster change",
  names: lookup(
    (ids) => tenantPrisma.rosterOverride.findMany({ where: { id: { in: ids } }, select: { id: true, date: true, employee: { select: { name: true } } } }),
    (row) => [row.id, `${row.employee.name} · ${day(row.date)}`],
  ),
});

// Spec 38: a delegation is named by who lends and who covers.
registerRecordType({
  type: "Delegation",
  label: "Delegation",
  names: lookup(
    (ids) =>
      tenantPrisma.delegation.findMany({
        where: { id: { in: ids } },
        select: { id: true, delegator: { select: { name: true, email: true, employee: { select: { name: true } } } }, delegate: { select: { name: true, email: true, employee: { select: { name: true } } } } },
      }),
    (row) => [
      row.id,
      `${row.delegator.employee?.name ?? row.delegator.name ?? row.delegator.email} → ${row.delegate.employee?.name ?? row.delegate.name ?? row.delegate.email}`,
    ],
  ),
});

// Spec 52-56: attendance records an HR filter can search the audit trail by.
registerRecordType({
  type: "AttendanceDay",
  label: "Attendance day",
  names: lookup(
    (ids) => tenantPrisma.attendanceDay.findMany({ where: { id: { in: ids } }, select: { id: true, date: true, employee: { select: { name: true, code: true } } } }),
    (row) => [row.id, `${row.employee.name} (${row.employee.code}) · ${row.date.toISOString().slice(0, 10)}`],
  ),
});

registerRecordType({
  type: "AttendanceRegularization",
  label: "Attendance regularization",
  names: lookup(
    (ids) => tenantPrisma.attendanceRegularization.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, date: true, employee: { select: { name: true, code: true } } } }),
    (row) => [row.id, `${row.employee.name} (${row.employee.code}) · ${row.kind} · ${row.date.toISOString().slice(0, 10)}`],
  ),
});

registerRecordType({
  type: "AttendanceErrorReport",
  label: "Attendance error report",
  names: lookup(
    (ids) => tenantPrisma.attendanceErrorReport.findMany({ where: { id: { in: ids } }, select: { id: true, attendanceDay: { select: { date: true } }, employee: { select: { name: true, code: true } } } }),
    (row) => [row.id, `${row.employee.name} (${row.employee.code}) · ${row.attendanceDay.date.toISOString().slice(0, 10)}`],
  ),
});

registerRecordType({
  type: "PeriodLock",
  label: "Attendance period lock",
  names: lookup(
    (ids) => tenantPrisma.periodLock.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, periodStart: true, periodEnd: true } }),
    (row) => [row.id, `${row.kind} period ${row.periodStart.toISOString().slice(0, 10)} to ${row.periodEnd.toISOString().slice(0, 10)}`],
  ),
});

registerRecordType({
  type: "PunchReview",
  label: "Punch review",
  names: lookup(
    (ids) => tenantPrisma.punchReview.findMany({ where: { id: { in: ids } }, select: { id: true, punch: { select: { punchedAt: true } } } }),
    (row) => [row.id, `Review of punch at ${row.punch.punchedAt.toISOString()}`],
  ),
});

// The automatic clock-out writes its system punch's id (`attendance.auto_clock_out`).
registerRecordType({
  type: "PunchLog",
  label: "Attendance punch",
  names: lookup(
    (ids) => tenantPrisma.punchLog.findMany({ where: { id: { in: ids } }, select: { id: true, punchedAt: true, employee: { select: { name: true, code: true } } } }),
    (row) => [row.id, `${row.employee ? `${row.employee.name} (${row.employee.code}) · ` : ""}automatic clock out at ${row.punchedAt.toISOString()}`],
  ),
});

// Spec 57/58: leave identity and ledger postings. A ledger row names its type and amount only, never the employee.
registerRecordType({
  type: "LeaveType",
  label: "Leave type",
  names: lookup(
    (ids) => tenantPrisma.leaveType.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } }),
    (row) => [row.id, `${row.code} · ${row.name}`],
  ),
});

registerRecordType({
  type: "LeaveLedgerEntry",
  label: "Leave ledger entry",
  names: lookup(
    (ids) => tenantPrisma.leaveLedgerEntry.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, amount: true, leaveType: { select: { code: true, unit: true } } } }),
    (row) => [row.id, `${row.leaveType.code} · ${row.kind} · ${row.amount.toFixed(2)} ${row.leaveType.unit}`],
  ),
});

// `audit.export` rows record the export's correlation id; there is no row behind it to look up.
registerRecordType({
  type: "AuditLog",
  label: "Audit log",
  names: async (ids) => new Map(ids.map((id) => [id, "Export"])),
});

// Not registered on purpose: `TenantModule`, `Device` and `Job` rows are written by the platform console with a null
// tenant, which a tenant's audit reader never returns. Registering them here would offer a filter that can
// only ever be empty.

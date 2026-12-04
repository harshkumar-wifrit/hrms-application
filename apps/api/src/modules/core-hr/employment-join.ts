// Where an employee's history begins (spec 35): the `join` event and first primary reporting line written with every
// new employee, and the per-tenant schedule of the daily job that applies future-dated events. No database client is
// imported here — the callers pass their own transaction — so both the tenant code that creates an employee and the
// platform code that creates a tenant (whose first admin is an employee) can use it.
import { EmployeeStatus } from "@hrms/shared";
import type { Prisma } from "../../generated/prisma/client.js";
import { dateOfIso } from "../../lib/dates.js";
import type { EventChanges, Projection } from "./employment-timeline.js";

export const PROJECTION_SELECT = {
  legalEntityId: true,
  branchId: true,
  departmentId: true,
  designationId: true,
  managerId: true,
  status: true,
} as const satisfies Prisma.EmployeeSelect;

export const projectionOf = (row: Prisma.EmployeeGetPayload<{ select: typeof PROJECTION_SELECT }>): Projection => ({
  legalEntityId: row.legalEntityId,
  branchId: row.branchId,
  departmentId: row.departmentId,
  designationId: row.designationId,
  managerId: row.managerId,
  status: row.status as EmployeeStatus,
});

// Structural, like writeAudit's client: the tenant transaction (employee create) and the platform one (tenant create)
// are different extended clients, but both accept these calls.
type JoinWriter = {
  employmentEvent: { create: (args: { data: Prisma.EmploymentEventUncheckedCreateInput }) => PromiseLike<unknown> };
  reportingLine: { create: (args: { data: Prisma.ReportingLineUncheckedCreateInput }) => PromiseLike<unknown> };
};

/**
 * The `join` event and first primary line of a new employee, inside the creating transaction. The join carries every
 * projected field (null ones too), so "as of" any date after joining has a value for each.
 */
export const recordJoin = async (
  tx: JoinWriter,
  params: { tenantId: string; employeeId: string; joinedAt: string; values: Projection; actorUserId: string },
): Promise<void> => {
  const { tenantId, employeeId, joinedAt, values } = params;
  const changes: EventChanges = {
    legalEntityId: { from: null, to: values.legalEntityId },
    branchId: { from: null, to: values.branchId },
    departmentId: { from: null, to: values.departmentId },
    designationId: { from: null, to: values.designationId },
    managerId: { from: null, to: values.managerId },
    status: { from: null, to: values.status },
  };
  await tx.employmentEvent.create({
    data: {
      tenantId,
      employeeId,
      type: "join",
      effectiveDate: dateOfIso(joinedAt),
      changes,
      createdBy: params.actorUserId,
      appliedAt: new Date(),
    },
  });
  if (values.managerId) {
    await tx.reportingLine.create({
      data: { tenantId, employeeId, managerEmployeeId: values.managerId, kind: "primary", effectiveFrom: dateOfIso(joinedAt) },
    });
  }
};

/** The daily job that applies future-dated events on their date. Each tenant has one schedule for it. */
export const EMPLOYMENT_EVENTS_JOB_TYPE = "employment.apply-due-events";

/** The tenant's schedule row: 00:05 every day on the tenant's own clock. Written when a tenant is created. */
export const employmentEventsSchedule = (tenantId: string, timezone: string) => ({
  tenantId,
  type: EMPLOYMENT_EVENTS_JOB_TYPE,
  cron: "5 0 * * *",
  timezone,
});

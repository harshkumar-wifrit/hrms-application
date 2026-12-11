import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Prisma } from "../generated/prisma/client.js";
import { tenantPrisma, TENANT_SCOPED_MODELS } from "../lib/tenant-scope.js";
import {
  cleanupCreated,
  createTenant,
  seedAllModels,
  type SeededRows,
  type TestTenant,
} from "../test-support/factories.js";
import { inTenant } from "../test-support/tenant-context.js";

// Models that carry a tenantId but are written by the platform console, so the scoped client must NOT
// filter them (it would break the platform's cross-tenant reads). Adding a model here is a decision.
const PLATFORM_MODELS_WITH_TENANT_ID = new Set(["TenantModule", "Device", "Invoice"]);

const modelsWithTenantId = (): string[] =>
  Object.values(Prisma.ModelName).filter((model) => {
    // Prisma 7's generated client has no Prisma.dmmf; each model's scalar fields are exported as an enum.
    const scalarFields = (Prisma as unknown as Record<string, Record<string, string> | undefined>)[`${model}ScalarFieldEnum`];
    if (!scalarFields) throw new Error(`No ${model}ScalarFieldEnum on the generated client — did the generator change?`);
    return "tenantId" in scalarFields;
  });

describe("AC-01 model coverage guard", () => {
  it("every model with a tenantId is tenant-scoped or on the platform allow-list", () => {
    const unaccounted = modelsWithTenantId().filter(
      (model) => !TENANT_SCOPED_MODELS.has(model) && !PLATFORM_MODELS_WITH_TENANT_ID.has(model),
    );
    expect(
      unaccounted,
      `Model(s) ${unaccounted.join(", ")} have a tenantId but are neither in TENANT_SCOPED_MODELS ` +
        "(apps/api/src/lib/tenant-scope.ts) nor PLATFORM_MODELS_WITH_TENANT_ID in this test. " +
        "Add it to TENANT_SCOPED_MODELS and give it an isolation case, or justify the allow-list entry.",
    ).toEqual([]);
  });

  it("TENANT_SCOPED_MODELS and the allow-list only name models that exist and carry a tenantId", () => {
    const withTenantId = new Set(modelsWithTenantId());
    for (const model of [...TENANT_SCOPED_MODELS, ...PLATFORM_MODELS_WITH_TENANT_ID]) {
      expect(withTenantId.has(model), `${model} is listed but has no tenantId field (or does not exist)`).toBe(true);
    }
  });

  it("no model is on both lists", () => {
    const both = [...TENANT_SCOPED_MODELS].filter((model) => PLATFORM_MODELS_WITH_TENANT_ID.has(model));
    expect(both).toEqual([]);
  });
});

describe("AC-01 scoped client", () => {
  let a: TestTenant;
  let b: TestTenant;
  let rowsA: SeededRows;
  let rowsB: SeededRows;

  beforeAll(async () => {
    a = await createTenant();
    b = await createTenant();
    rowsA = await seedAllModels(a);
    rowsB = await seedAllModels(b);
  });

  afterAll(cleanupCreated);

  it("throws when a tenant-scoped model is queried outside runWithTenantContext", async () => {
    await expect(tenantPrisma.employee.findMany()).rejects.toThrow(/without tenant context/);
    await expect(tenantPrisma.auditLog.count()).rejects.toThrow(/without tenant context/);
    await expect(tenantPrisma.department.create({ data: { tenantId: a.id, name: "x" } })).rejects.toThrow(
      /without tenant context/,
    );
  });

  // Spec 23: every tenantPrisma statement sets `app.tenant_id` in the database first, so a context is
  // required even for models the extension does not rewrite (Module, Tenant, TenantModule…).
  it("requires a context for every model, including ones the extension does not rewrite", async () => {
    await expect(tenantPrisma.module.count()).rejects.toThrow(/without tenant context/);
    await expect(inTenant(a.id, () => tenantPrisma.module.count())).resolves.toBeGreaterThanOrEqual(4);
  });

  // One read per tenant-scoped model through the real extension: A's context returns A's row and never B's.
  const readers: Record<string, (id: string) => Promise<{ id: string }[]>> = {
    User: () => tenantPrisma.user.findMany(),
    Employee: () => tenantPrisma.employee.findMany(),
    EmployeeGroup: () => tenantPrisma.employeeGroup.findMany(),
    EmployeeGroupMembership: () => tenantPrisma.employeeGroupMembership.findMany(),
    Department: () => tenantPrisma.department.findMany(),
    Designation: () => tenantPrisma.designation.findMany(),
    LegalEntity: () => tenantPrisma.legalEntity.findMany(),
    Branch: () => tenantPrisma.branch.findMany(),
    CostCentre: () => tenantPrisma.costCentre.findMany(),
    RoleDefinition: () => tenantPrisma.roleDefinition.findMany(),
    RoleGrant: () => tenantPrisma.roleGrant.findMany(),
    UserRole: () => tenantPrisma.userRole.findMany(),
    FieldGrant: () => tenantPrisma.fieldGrant.findMany(),
    Notification: () => tenantPrisma.notification.findMany(),
    NotificationPreference: () => tenantPrisma.notificationPreference.findMany(),
    NotificationDelivery: () => tenantPrisma.notificationDelivery.findMany(),
    NotificationTemplateOverride: () => tenantPrisma.notificationTemplateOverride.findMany(),
    NotificationUserSetting: () => tenantPrisma.notificationUserSetting.findMany(),
    NotificationDigest: () => tenantPrisma.notificationDigest.findMany(),
    PolicyVersion: () => tenantPrisma.policyVersion.findMany(),
    PeriodLock: () => tenantPrisma.periodLock.findMany(),
    EmployeeEducation: () => tenantPrisma.employeeEducation.findMany(),
    BankAccount: () => tenantPrisma.bankAccount.findMany(),
    StatutoryIdentifier: () => tenantPrisma.statutoryIdentifier.findMany(),
    DependentContact: () => tenantPrisma.dependentContact.findMany(),
    EmployeeCodeCounter: () => tenantPrisma.employeeCodeCounter.findMany(),
    EmploymentEvent: () => tenantPrisma.employmentEvent.findMany(),
    ReportingLine: () => tenantPrisma.reportingLine.findMany(),
    DocumentType: () => tenantPrisma.documentType.findMany(),
    Document: () => tenantPrisma.document.findMany(),
    DocumentReminder: () => tenantPrisma.documentReminder.findMany(),
    ApprovalChain: () => tenantPrisma.approvalChain.findMany(),
    ApprovalRequest: () => tenantPrisma.approvalRequest.findMany(),
    ProfileChange: () => tenantPrisma.profileChange.findMany(),
    Resignation: () => tenantPrisma.resignation.findMany(),
    OnboardingTemplate: () => tenantPrisma.onboardingTemplate.findMany(),
    OnboardingTemplateVersion: () => tenantPrisma.onboardingTemplateVersion.findMany(),
    EmployeeJoining: () => tenantPrisma.employeeJoining.findMany(),
    JoiningFormItem: () => tenantPrisma.joiningFormItem.findMany(),
    TaskBundle: () => tenantPrisma.taskBundle.findMany(),
    Task: () => tenantPrisma.task.findMany(),
    HolidayCalendar: () => tenantPrisma.holidayCalendar.findMany(),
    Holiday: () => tenantPrisma.holiday.findMany(),
    HolidayCalendarAssignment: () => tenantPrisma.holidayCalendarAssignment.findMany(),
    EmployeeOptionalHoliday: () => tenantPrisma.employeeOptionalHoliday.findMany(),
    UserPermissionOverride: () => tenantPrisma.userPermissionOverride.findMany(),
    ApprovalStep: () => tenantPrisma.approvalStep.findMany(),
    Delegation: () => tenantPrisma.delegation.findMany(),
    DeviceUserMap: () => tenantPrisma.deviceUserMap.findMany(),
    PunchLog: () => tenantPrisma.punchLog.findMany(),
    AttendanceDay: () => tenantPrisma.attendanceDay.findMany(),
    PunchLocation: () => tenantPrisma.punchLocation.findMany(),
    PunchReview: () => tenantPrisma.punchReview.findMany(),
    LocationAcknowledgement: () => tenantPrisma.locationAcknowledgement.findMany(),
    AttendanceDayRevision: () => tenantPrisma.attendanceDayRevision.findMany(),
    AttendanceRegularization: () => tenantPrisma.attendanceRegularization.findMany(),
    PostLockAdjustment: () => tenantPrisma.postLockAdjustment.findMany(),
    AttendanceLockDay: () => tenantPrisma.attendanceLockDay.findMany(),
    AttendanceErrorReport: () => tenantPrisma.attendanceErrorReport.findMany(),
    AttendanceNoticeClaim: () => tenantPrisma.attendanceNoticeClaim.findMany(),
    Shift: () => tenantPrisma.shift.findMany(),
    ShiftVersion: () => tenantPrisma.shiftVersion.findMany(),
    RotationPattern: () => tenantPrisma.rotationPattern.findMany(),
    RotationPatternStep: () => tenantPrisma.rotationPatternStep.findMany(),
    ShiftAssignment: () => tenantPrisma.shiftAssignment.findMany(),
    ShiftDefault: () => tenantPrisma.shiftDefault.findMany(),
    RosterOverride: () => tenantPrisma.rosterOverride.findMany(),
    LeaveRequest: () => tenantPrisma.leaveRequest.findMany(),
    LeaveLedgerEntry: () => tenantPrisma.leaveLedgerEntry.findMany(),
    LeaveType: () => tenantPrisma.leaveType.findMany(),
    AuditLog: () => tenantPrisma.auditLog.findMany(),
    Job: () => tenantPrisma.job.findMany(),
    JobSchedule: () => tenantPrisma.jobSchedule.findMany(),
    ImportBatch: () => tenantPrisma.importBatch.findMany(),
    ImportRow: () => tenantPrisma.importRow.findMany(),
  };

  const rowKeyFor: Record<string, keyof SeededRows> = {
    User: "user",
    Employee: "employee",
    EmployeeGroup: "employeeGroup",
    EmployeeGroupMembership: "employeeGroupMembership",
    Department: "department",
    Designation: "designation",
    LegalEntity: "legalEntity",
    Branch: "branch",
    CostCentre: "costCentre",
    RoleDefinition: "role",
    RoleGrant: "roleGrant",
    UserRole: "userRole",
    FieldGrant: "fieldGrant",
    Notification: "notification",
    NotificationPreference: "notificationPreference",
    NotificationDelivery: "notificationDelivery",
    NotificationTemplateOverride: "notificationTemplateOverride",
    NotificationUserSetting: "notificationUserSetting",
    NotificationDigest: "notificationDigest",
    PolicyVersion: "policyVersion",
    PeriodLock: "periodLock",
    EmployeeEducation: "employeeEducation",
    BankAccount: "bankAccount",
    StatutoryIdentifier: "statutoryIdentifier",
    DependentContact: "dependentContact",
    EmployeeCodeCounter: "employeeCodeCounter",
    EmploymentEvent: "employmentEvent",
    ReportingLine: "reportingLine",
    DocumentType: "documentType",
    Document: "document",
    DocumentReminder: "documentReminder",
    ApprovalChain: "approvalChain",
    ApprovalRequest: "approvalRequest",
    ProfileChange: "profileChange",
    Resignation: "resignation",
    OnboardingTemplate: "onboardingTemplate",
    OnboardingTemplateVersion: "onboardingTemplateVersion",
    EmployeeJoining: "employeeJoining",
    JoiningFormItem: "joiningFormItem",
    TaskBundle: "taskBundle",
    Task: "task",
    HolidayCalendar: "holidayCalendar",
    Holiday: "holiday",
    HolidayCalendarAssignment: "holidayCalendarAssignment",
    EmployeeOptionalHoliday: "employeeOptionalHoliday",
    UserPermissionOverride: "userPermissionOverride",
    ApprovalStep: "approvalStep",
    Delegation: "delegation",
    DeviceUserMap: "deviceUserMap",
    PunchLog: "punchLog",
    AttendanceDay: "attendanceDay",
    PunchLocation: "punchLocation",
    PunchReview: "punchReview",
    LocationAcknowledgement: "locationAcknowledgement",
    AttendanceDayRevision: "attendanceDayRevision",
    AttendanceRegularization: "attendanceRegularization",
    PostLockAdjustment: "postLockAdjustment",
    AttendanceLockDay: "attendanceLockDay",
    AttendanceErrorReport: "attendanceErrorReport",
    AttendanceNoticeClaim: "attendanceNoticeClaim",
    Shift: "shift",
    ShiftVersion: "shiftVersion",
    RotationPattern: "rotationPattern",
    RotationPatternStep: "rotationPatternStep",
    ShiftAssignment: "shiftAssignment",
    ShiftDefault: "shiftDefault",
    RosterOverride: "rosterOverride",
    LeaveRequest: "leaveRequest",
    LeaveLedgerEntry: "leaveLedgerEntry",
    LeaveType: "leaveType",
    AuditLog: "auditLog",
    Job: "job",
    JobSchedule: "jobSchedule",
    ImportBatch: "importBatch",
    ImportRow: "importRow",
  };

  it("has a reader for every model in TENANT_SCOPED_MODELS (a new scoped model needs an isolation case)", () => {
    expect(Object.keys(readers).sort()).toEqual([...TENANT_SCOPED_MODELS].sort());
    expect(Object.keys(rowKeyFor).sort()).toEqual([...TENANT_SCOPED_MODELS].sort());
  });

  for (const model of Object.keys(readers)) {
    it(`${model}: tenant A's context sees A's row and never B's`, async () => {
      const key = rowKeyFor[model]!;
      const visible = await inTenant(a.id, () => readers[model]!(a.id));
      const ids = visible.map((row) => row.id);
      expect(ids).toContain(rowsA[key].id);
      expect(ids).not.toContain(rowsB[key].id);
    });
  }

  it("a single-record lookup by another tenant's id resolves to null", async () => {
    const found = await inTenant(a.id, () =>
      tenantPrisma.employee.findUnique({ where: { id: rowsB.employee.id } }),
    );
    expect(found).toBeNull();
  });

  it("update/delete by another tenant's id is refused and leaves the row alone", async () => {
    await expect(
      inTenant(a.id, () =>
        tenantPrisma.department.update({ where: { id: rowsB.department.id }, data: { name: "hijacked" } }),
      ),
    ).rejects.toThrow();
    await expect(
      inTenant(a.id, () => tenantPrisma.department.delete({ where: { id: rowsB.department.id } })),
    ).rejects.toThrow();

    const still = await inTenant(b.id, () =>
      tenantPrisma.department.findUnique({ where: { id: rowsB.department.id } }),
    );
    expect(still?.name).toBe(rowsB.department.name);
  });

  it("a tenantId in create data is overwritten by the context's", async () => {
    const made = await inTenant(a.id, () =>
      tenantPrisma.department.create({ data: { tenantId: b.id, name: `Smuggled ${a.marker}` } }),
    );
    expect(made.tenantId).toBe(a.id);
  });
});

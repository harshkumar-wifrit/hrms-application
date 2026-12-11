// Row factories for the real-Postgres suite. They write through the owner client (`ownerPrisma`) as the test
// database's owner — deliberately outside the tenant scope, so a test can seed tenant B while acting as
// tenant A. Everything a file creates is tracked so `cleanupCreated()` can remove it afterwards (the
// global teardown truncate is only the backstop).
import { randomUUID } from "node:crypto";
import bcrypt from "bcrypt";
import { ModuleCode, Role, type Role as RoleType } from "@hrms/shared";
import type { Prisma } from "../generated/prisma/client.js";
import { deleteLedgerRows, ownerPrisma } from "./owner-prisma.js";
import { signAccessToken } from "../lib/tokens.js";
import { seedRoleTemplates } from "../lib/access/role-seed.js";
import { PRIMARY_ROLE_TEMPLATE, type RoleTemplateCode } from "../lib/access/role-templates.js";
import { encryptField } from "../lib/field-protection/field-encryption.js";
import { fieldKeyProvider, hashField } from "../lib/field-protection/field-encryption-provider.js";
import { projectionOf, recordJoin } from "../modules/core-hr/employment-join.js";
import { seedDocumentTypes } from "../modules/documents/document-type-defaults.js";
import { fixtureId } from "./fixture-id.js";

export const ALL_MODULES = Object.values(ModuleCode) as ModuleCode[];

const created = { tenantIds: new Set<string>(), platformUserIds: new Set<string>() };

// Never all digits: a fixture name must not look like an account number to the no-sensitive-data assertions.
const rand = fixtureId;
const daysFromNow = (days: number): Date => new Date(Date.now() + days * 24 * 60 * 60 * 1000);

/**
 * `legalEntityId` is the tenant's default legal entity — every employee needs one (spec 24). `roleIds` is
 * the tenant's copy of each of the 13 role templates (spec 25), by template code.
 */
export type TestTenant = {
  id: string;
  name: string;
  slug: string;
  marker: string;
  legalEntityId: string;
  roleIds: Record<RoleTemplateCode, string>;
};

export const createTenant = async (
  options: { name?: string; modules?: readonly ModuleCode[]; timezone?: string } = {},
): Promise<TestTenant> => {
  const marker = rand();
  const slug = `t-${marker}`;
  const name = options.name ?? `Test Company ${marker}`;
  const tenant = await ownerPrisma.tenant.create({
    data: {
      name,
      slug,
      ...(options.timezone ? { timezone: options.timezone } : {}),
      legalEntities: { create: { name } },
      modules: {
        create: (options.modules ?? ALL_MODULES).map((moduleCode) => ({
          moduleCode,
          status: "active" as const,
          startsAt: daysFromNow(-30),
          endsAt: daysFromNow(365),
        })),
      },
    },
    include: { legalEntities: { select: { id: true } } },
  });
  created.tenantIds.add(tenant.id);
  // In one transaction, as tenant creation does (`modules/tenants/service.ts`): a concurrent statement that reads every
  // tenant's roles — another file replaying a migration's grant back-fill — must never see a role without its grants.
  const roleIds = Object.fromEntries(await ownerPrisma.$transaction((tx) => seedRoleTemplates(tx, tenant.id))) as Record<RoleTemplateCode, string>;
  // As a real tenant starts (spec 36): the default document types.
  await seedDocumentTypes(ownerPrisma, tenant.id);
  return { id: tenant.id, name: tenant.name, slug, marker, legalEntityId: tenant.legalEntities[0]!.id, roleIds };
};

export const createEmployee = async (
  tenant: TestTenant,
  overrides: Partial<
    Pick<
      Prisma.EmployeeUncheckedCreateInput,
      "name" | "managerId" | "departmentId" | "designationId" | "legalEntityId" | "branchId" | "costCentreId" | "status"
    >
  > = {},
): Promise<Prisma.EmployeeModel> => {
  const suffix = rand();
  const employee = await ownerPrisma.employee.create({
    data: {
      tenantId: tenant.id,
      legalEntityId: tenant.legalEntityId,
      code: `E-${suffix}`,
      name: overrides.name ?? `Person ${suffix} ${tenant.marker}`,
      email: `emp-${suffix}@${tenant.marker}.test.example`,
      joinedAt: new Date("2024-01-15T00:00:00.000Z"),
      ...overrides,
    },
  });
  // What the service writes with every new employee (spec 35): the join event, and the primary reporting line that
  // team scope reads — without it a manager would see none of the reports this factory gives them.
  await recordJoin(ownerPrisma, {
    tenantId: tenant.id,
    employeeId: employee.id,
    joinedAt: employee.joinedAt.toISOString().slice(0, 10),
    values: projectionOf(employee),
    actorUserId: "system",
  });
  return employee;
};

/**
 * Moves an employee's primary manager from `from` (a date) the way a manager-change event does, as the owner: the
 * open line is closed the day before and a new one opens. For tests that need the live hierarchy to change without
 * going through the API.
 */
export const changeManager = async (employeeId: string, managerId: string | null, from: string): Promise<void> => {
  const employee = await ownerPrisma.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { tenantId: true } });
  const start = new Date(`${from}T00:00:00.000Z`);
  await ownerPrisma.reportingLine.updateMany({
    where: { employeeId, kind: "primary", effectiveTo: null },
    data: { effectiveTo: new Date(start.getTime() - 24 * 60 * 60 * 1000) },
  });
  if (managerId) {
    await ownerPrisma.reportingLine.create({
      data: { tenantId: employee.tenantId, employeeId, managerEmployeeId: managerId, kind: "primary", effectiveFrom: start },
    });
  }
  await ownerPrisma.employee.update({ where: { id: employeeId }, data: { managerId } });
};

export type CreateUserOptions = {
  /** Back the login with a new Employee (decision D14: every non-platform user has one). Default true. */
  withEmployee?: boolean;
  /** Link an existing employee instead of creating one. */
  employee?: Prisma.EmployeeModel;
  /** Set to a known password (bcrypt, low cost) when the test signs in through /api/auth/login. */
  password?: string;
  status?: "active" | "invited" | "disabled";
  /**
   * The role templates the user holds. Default: the one their primary role maps to (what the migration's
   * backfill gave every existing user). Pass `[]` for a user with no role at all.
   */
  templates?: readonly RoleTemplateCode[];
};

export type TestUser = Prisma.UserModel & { role: RoleType };

export const createUser = async (
  tenant: TestTenant,
  role: RoleType,
  options: CreateUserOptions = {},
): Promise<{ user: TestUser; employee: Prisma.EmployeeModel | null }> => {
  const employee = options.employee ?? (options.withEmployee === false ? null : await createEmployee(tenant));
  const suffix = rand();
  // Cost 4 keeps the sign-in tests quick; the server compares with whatever cost the hash carries.
  const password = options.password ? await bcrypt.hash(options.password, 4) : `!unusable-${suffix}`;
  const user = await ownerPrisma.user.create({
    data: {
      tenantId: tenant.id,
      name: employee ? null : `Login ${suffix}`,
      email: `${role}-${suffix}@${tenant.marker}.test.example`,
      password,
      role,
      status: options.status ?? "active",
      employeeId: employee?.id ?? null,
    },
  });
  const templates = options.templates ?? (role in PRIMARY_ROLE_TEMPLATE ? [PRIMARY_ROLE_TEMPLATE[role as keyof typeof PRIMARY_ROLE_TEMPLATE]] : []);
  for (const code of templates) await grantRole(tenant, user.id, code);
  return { user: user as TestUser, employee };
};

export type RoleTargets = { scopeEntityId?: string; scopeBranchId?: string; scopeDepartmentId?: string };

/** Gives a user one of the tenant's role templates (optionally narrowed), as the owner — no checks, no audit. */
export const grantRole = async (
  tenant: TestTenant,
  userId: string,
  code: RoleTemplateCode,
  targets: RoleTargets = {},
): Promise<Prisma.UserRoleModel> =>
  ownerPrisma.userRole.create({
    data: { tenantId: tenant.id, userId, roleId: tenant.roleIds[code], grantedBy: "system", ...targets },
  });

export const createPlatformAdmin = async (options: { password?: string } = {}): Promise<TestUser> => {
  const suffix = rand();
  const user = await ownerPrisma.user.create({
    data: {
      tenantId: null,
      name: `Platform ${suffix}`,
      email: `platform-${suffix}@platform.test.example`,
      password: options.password ? await bcrypt.hash(options.password, 4) : `!unusable-${suffix}`,
      role: Role.PlatformAdmin,
      status: "active",
    },
  });
  created.platformUserIds.add(user.id);
  return user as TestUser;
};

export type EmployeeTree = {
  /** Manager's manager — above the team, must not be visible to the manager. */
  top: Prisma.EmployeeModel;
  manager: Prisma.EmployeeModel;
  direct: Prisma.EmployeeModel;
  /** Reports to `direct`, so an indirect report of `manager`. */
  indirect: Prisma.EmployeeModel;
  /** Same tenant, no reporting line to `manager`. */
  outsider: Prisma.EmployeeModel;
};

export const createEmployeeTree = async (tenant: TestTenant): Promise<EmployeeTree> => {
  const top = await createEmployee(tenant, { name: `Top ${tenant.marker}` });
  const manager = await createEmployee(tenant, { name: `Manager ${tenant.marker}`, managerId: top.id });
  const direct = await createEmployee(tenant, { name: `Direct ${tenant.marker}`, managerId: manager.id });
  const indirect = await createEmployee(tenant, { name: `Indirect ${tenant.marker}`, managerId: direct.id });
  const outsider = await createEmployee(tenant, { name: `Outsider ${tenant.marker}` });
  return { top, manager, direct, indirect, outsider };
};

export type TestSession = { userId: string; tenantId: string | null; role: RoleType; cookie: string };

/** A real access token (same secret and verification as production) as a ready-to-send Cookie header. */
export const tokenFor = (user: { id: string; tenantId: string | null; role: RoleType }): TestSession => ({
  userId: user.id,
  tenantId: user.tenantId,
  role: user.role,
  cookie: `access_token=${signAccessToken({ userId: user.id, tenantId: user.tenantId, role: user.role })}`,
});

export type SeededRows = {
  department: Prisma.DepartmentModel;
  designation: Prisma.DesignationModel;
  legalEntity: Prisma.LegalEntityModel;
  branch: Prisma.BranchModel;
  costCentre: Prisma.CostCentreModel;
  shift: Prisma.ShiftModel;
  shiftVersion: Prisma.ShiftVersionModel;
  rotationPattern: Prisma.RotationPatternModel;
  rotationPatternStep: Prisma.RotationPatternStepModel;
  shiftAssignment: Prisma.ShiftAssignmentModel;
  shiftDefault: Prisma.ShiftDefaultModel;
  rosterOverride: Prisma.RosterOverrideModel;
  employeeGroup: Prisma.EmployeeGroupModel;
  employeeGroupMembership: Prisma.EmployeeGroupMembershipModel;
  employee: Prisma.EmployeeModel;
  user: Prisma.UserModel;
  role: Prisma.RoleDefinitionModel;
  roleGrant: Prisma.RoleGrantModel;
  userRole: Prisma.UserRoleModel;
  fieldGrant: Prisma.FieldGrantModel;
  /** Spec 78: one active individual override of the seeded user — a Deny of a key they do not hold, so it changes nothing. */
  userPermissionOverride: Prisma.UserPermissionOverrideModel;
  notification: Prisma.NotificationModel;
  notificationPreference: Prisma.NotificationPreferenceModel;
  notificationDelivery: Prisma.NotificationDeliveryModel;
  notificationTemplateOverride: Prisma.NotificationTemplateOverrideModel;
  notificationUserSetting: Prisma.NotificationUserSettingModel;
  notificationDigest: Prisma.NotificationDigestModel;
  policyVersion: Prisma.PolicyVersionModel;
  periodLock: Prisma.PeriodLockModel;
  employeeEducation: Prisma.EmployeeEducationModel;
  bankAccount: Prisma.BankAccountModel;
  statutoryIdentifier: Prisma.StatutoryIdentifierModel;
  dependentContact: Prisma.DependentContactModel;
  employeeCodeCounter: Prisma.EmployeeCodeCounterModel;
  employmentEvent: Prisma.EmploymentEventModel;
  reportingLine: Prisma.ReportingLineModel;
  documentType: Prisma.DocumentTypeModel;
  document: Prisma.DocumentModel;
  documentReminder: Prisma.DocumentReminderModel;
  approvalChain: Prisma.ApprovalChainModel;
  approvalRequest: Prisma.ApprovalRequestModel;
  approvalStep: Prisma.ApprovalStepModel;
  profileChange: Prisma.ProfileChangeModel;
  resignation: Prisma.ResignationModel;
  onboardingTemplate: Prisma.OnboardingTemplateModel;
  onboardingTemplateVersion: Prisma.OnboardingTemplateVersionModel;
  employeeJoining: Prisma.EmployeeJoiningModel;
  joiningFormItem: Prisma.JoiningFormItemModel;
  taskBundle: Prisma.TaskBundleModel;
  task: Prisma.TaskModel;
  holidayCalendar: Prisma.HolidayCalendarModel;
  holiday: Prisma.HolidayModel;
  holidayCalendarAssignment: Prisma.HolidayCalendarAssignmentModel;
  employeeOptionalHoliday: Prisma.EmployeeOptionalHolidayModel;
  delegation: Prisma.DelegationModel;
  device: Prisma.DeviceModel;
  deviceUserMap: Prisma.DeviceUserMapModel;
  punchLog: Prisma.PunchLogModel;
  attendanceDay: Prisma.AttendanceDayModel;
  punchLocation: Prisma.PunchLocationModel;
  punchReview: Prisma.PunchReviewModel;
  locationAcknowledgement: Prisma.LocationAcknowledgementModel;
  attendanceDayRevision: Prisma.AttendanceDayRevisionModel;
  attendanceRegularization: Prisma.AttendanceRegularizationModel;
  postLockAdjustment: Prisma.PostLockAdjustmentModel;
  attendanceLockDay: Prisma.AttendanceLockDayModel;
  attendanceErrorReport: Prisma.AttendanceErrorReportModel;
  attendanceNoticeClaim: Prisma.AttendanceNoticeClaimModel;
  leaveRequest: Prisma.LeaveRequestModel;
  leaveLedgerEntry: Prisma.LeaveLedgerEntryModel;
  leaveType: Prisma.LeaveTypeModel;
  auditLog: Prisma.AuditLogModel;
  invoice: Prisma.InvoiceModel;
  job: Prisma.JobModel;
  jobSchedule: Prisma.JobScheduleModel;
  importBatch: Prisma.ImportBatchModel;
  importRow: Prisma.ImportRowModel;
};

/**
 * One row in every tenant-scoped model (plus the platform-written ones that carry a tenantId), so a
 * leak of any model is detectable. Every readable string carries the tenant's marker.
 */
export const seedAllModels = async (tenant: TestTenant): Promise<SeededRows> => {
  const tag = tenant.marker;
  const department = await ownerPrisma.department.create({ data: { tenantId: tenant.id, name: `Dept ${tag}` } });
  const designation = await ownerPrisma.designation.create({ data: { tenantId: tenant.id, name: `Desig ${tag}` } });
  const legalEntity = await ownerPrisma.legalEntity.findUniqueOrThrow({ where: { id: tenant.legalEntityId } });
  const branch = await ownerPrisma.branch.create({
    data: { tenantId: tenant.id, legalEntityId: legalEntity.id, name: `Branch ${tag}`, code: `BR-${tag}` },
  });
  const costCentre = await ownerPrisma.costCentre.create({
    data: { tenantId: tenant.id, code: `CC-${tag}`, name: `Cost centre ${tag}` },
  });
  const shift = await ownerPrisma.shift.create({
    data: { tenantId: tenant.id, code: `SH-${tag}`.toUpperCase().slice(0, 20), name: `Shift ${tag}`, kind: "fixed", createdBy: "test" },
  });
  const shiftVersion = await ownerPrisma.shiftVersion.create({
    data: {
      tenantId: tenant.id,
      shiftId: shift.id,
      effectiveFrom: new Date("2020-01-01T00:00:00.000Z"),
      startTime: "09:00",
      endTime: "18:00",
      crossesMidnight: false,
      createdBy: "test",
    },
  });
  const employee = await createEmployee(tenant, {
    name: `Seeded ${tag}`,
    departmentId: department.id,
    designationId: designation.id,
    branchId: branch.id,
    costCentreId: costCentre.id,
  });
  // Spec 50: one cross-tenant-detectable policy group for isolation probes; no group is mandatory for normal tenants.
  const employeeGroup = await ownerPrisma.employeeGroup.create({
    data: { tenantId: tenant.id, code: "SEED-GROUP", name: `Policy group ${tag}`, createdBy: "test" },
  });
  const employeeGroupMembership = await ownerPrisma.employeeGroupMembership.create({
    data: { tenantId: tenant.id, employeeId: employee.id, groupId: employeeGroup.id, effectiveFrom: new Date("2020-01-01T00:00:00.000Z"), assignedBy: "test" },
  });
  // Spec 49: one row of each roster table. The assignment and the one-day change are in 2020, so they never meet the
  // dates the isolation sweep writes (2031); the rotation stays a draft and the default is the seeded branch's own.
  const rotationPattern = await ownerPrisma.rotationPattern.create({
    data: { tenantId: tenant.id, name: `Rotation ${tag}`, anchorDate: new Date("2020-01-06T00:00:00.000Z"), status: "draft", createdBy: "test" },
  });
  const rotationPatternStep = await ownerPrisma.rotationPatternStep.create({
    data: { tenantId: tenant.id, patternId: rotationPattern.id, position: 1, shiftId: shift.id, days: 5 },
  });
  const shiftAssignment = await ownerPrisma.shiftAssignment.create({
    data: {
      tenantId: tenant.id, employeeId: employee.id, shiftId: shift.id,
      effectiveFrom: new Date("2020-01-01T00:00:00.000Z"), effectiveTo: new Date("2020-12-31T00:00:00.000Z"), createdBy: "test",
    },
  });
  const shiftDefault = await ownerPrisma.shiftDefault.create({
    data: { tenantId: tenant.id, branchId: branch.id, shiftId: shift.id, effectiveFrom: new Date("2020-01-01T00:00:00.000Z"), createdBy: "test" },
  });
  const rosterOverride = await ownerPrisma.rosterOverride.create({
    data: { tenantId: tenant.id, employeeId: employee.id, date: new Date("2020-06-01T00:00:00.000Z"), isOff: true, reason: `Seeded ${tag}`, createdBy: "test" },
  });
  const { user } = await createUser(tenant, Role.Employee, { employee });
  const userRole = await ownerPrisma.userRole.findFirstOrThrow({ where: { userId: user.id } });
  const role = await ownerPrisma.roleDefinition.findUniqueOrThrow({ where: { id: userRole.roleId } });
  const roleGrant = await ownerPrisma.roleGrant.findFirstOrThrow({ where: { roleId: role.id } });
  const fieldGrant = await ownerPrisma.fieldGrant.create({
    data: { tenantId: tenant.id, userId: user.id, group: "salary", reason: `Seed marker ${tag}`, grantedBy: "system" },
  });
  const userPermissionOverride = await ownerPrisma.userPermissionOverride.create({
    data: { tenantId: tenant.id, userId: user.id, permission: "report:export", effect: "deny", reason: `Seed marker ${tag}`, createdBy: "system" },
  });
  const notification = await ownerPrisma.notification.create({
    data: {
      tenantId: tenant.id,
      userId: user.id,
      type: "NT-01",
      category: "approval",
      title: `Seed notice ${tag}`,
      body: `Seed body ${tag}`,
      link: `/seed/${tag}`,
    },
  });
  const notificationPreference = await ownerPrisma.notificationPreference.create({
    data: { tenantId: tenant.id, userId: user.id, type: "NT-01", inApp: true, email: false },
  });
  const notificationDigest = await ownerPrisma.notificationDigest.create({
    data: { tenantId: tenant.id, userId: user.id, localDate: "2026-01-01", itemCount: 1, status: "sent", sendAfter: new Date("2026-01-01T03:00:00.000Z"), providerMessageId: `seed-digest-${tag}` },
  });
  const notificationDelivery = await ownerPrisma.notificationDelivery.create({
    data: { tenantId: tenant.id, notificationId: notification.id, channel: "email", status: "sent", attempts: 1, providerMessageId: `seed-${tag}`, digestPending: true, digestId: notificationDigest.id },
  });
  const notificationUserSetting = await ownerPrisma.notificationUserSetting.create({
    data: { tenantId: tenant.id, userId: user.id, quietMode: "custom", quietFrom: "22:00", quietTo: "07:00", digestEnabled: true },
  });
  const notificationTemplateOverride = await ownerPrisma.notificationTemplateOverride.create({
    data: { tenantId: tenant.id, type: "NT-01", channel: "email", subject: `Seed subject ${tag}`, body: `Seed text ${tag}`, updatedBy: user.id },
  });
  const policyVersion = await ownerPrisma.policyVersion.create({
    data: {
      tenantId: tenant.id,
      policyType: `seed.marker.${tag}`,
      effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
      config: { marker: tag },
      version: 1,
      changeReason: `Seed marker ${tag}`,
      createdBy: user.id,
    },
  });
  const periodLock = await ownerPrisma.periodLock.create({
    data: {
      tenantId: tenant.id,
      legalEntityId: legalEntity.id,
      kind: "attendance",
      periodStart: new Date("2025-01-01T00:00:00.000Z"),
      periodEnd: new Date("2025-01-31T00:00:00.000Z"),
      lockedBy: user.id,
    },
  });
  // The employee record's sections (spec 34). Encrypted with the app's own key provider, so a read decrypts them.
  const seal = (table: string, column: string, plaintext: string): Prisma.InputJsonValue =>
    encryptField(plaintext, { table, column, tenantId: tenant.id }, fieldKeyProvider) as unknown as Prisma.InputJsonValue;
  const employeeEducation = await ownerPrisma.employeeEducation.create({
    data: { tenantId: tenant.id, employeeId: employee.id, level: "graduate", institution: `College ${tag}` },
  });
  const accountNumber = `9${String(parseInt(tag.slice(0, 8), 16)).padStart(11, "0").slice(-11)}`;
  const bankAccount = await ownerPrisma.bankAccount.create({
    data: {
      tenantId: tenant.id,
      employeeId: employee.id,
      accountNumber: seal("BankAccount", "accountNumber", accountNumber),
      accountLast4: accountNumber.slice(-4),
      ifsc: seal("BankAccount", "ifsc", "HDFC0001234"),
      bankName: `Bank ${tag}`,
      holderName: `Holder ${tag}`,
      isPrimary: true,
      effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
    },
  });
  // A passport number unique to this tenant (letter + 7 digits from the marker), so seeding two tenants never clashes.
  const passport = `P${String(parseInt(tag.slice(0, 8), 16) % 10_000_000).padStart(7, "0")}`;
  const statutoryIdentifier = await ownerPrisma.statutoryIdentifier.create({
    data: {
      tenantId: tenant.id,
      employeeId: employee.id,
      type: "passport",
      value: seal("StatutoryIdentifier", "value", passport),
      valueHash: hashField(passport),
      last4: passport.slice(-4),
    },
  });
  const dependentContact = await ownerPrisma.dependentContact.create({
    data: { tenantId: tenant.id, employeeId: employee.id, kind: "emergency", name: `Contact ${tag}`, relationship: "Sibling", phone: "+91 90000 00000" },
  });
  const employeeCodeCounter = await ownerPrisma.employeeCodeCounter.create({
    data: { tenantId: tenant.id, series: `SEED${tag.slice(0, 4).toUpperCase()}-`, lastValue: 1 },
  });
  // Employment history (spec 35): a recorded event carrying the marker, and a dotted line to a second employee.
  const employmentEvent = await ownerPrisma.employmentEvent.create({
    data: {
      tenantId: tenant.id,
      employeeId: employee.id,
      type: "confirmation",
      effectiveDate: new Date("2025-02-01T00:00:00.000Z"),
      changes: {},
      reason: `Seed marker ${tag}`,
      createdBy: user.id,
      appliedAt: new Date(),
    },
  });
  const lead = await createEmployee(tenant, { name: `Lead ${tag}` });
  const reportingLine = await ownerPrisma.reportingLine.create({
    data: { tenantId: tenant.id, employeeId: employee.id, managerEmployeeId: lead.id, kind: "dotted", effectiveFrom: new Date("2025-02-01T00:00:00.000Z") },
  });
  // The document store (spec 36): a type, a clean document of it with a reminder already sent. No bytes are stored —
  // a download link is only a signature, so the sweep never needs the file.
  const documentType = await ownerPrisma.documentType.create({
    data: { tenantId: tenant.id, code: `seed_${tag}`, name: `Doc type ${tag}`, reminderLeadDays: [30], employeeCanView: true, employeeCanUpload: true },
  });
  const document = await ownerPrisma.document.create({
    data: {
      tenantId: tenant.id,
      employeeId: employee.id,
      typeId: documentType.id,
      filename: `seed-${tag}.pdf`,
      contentType: "application/pdf",
      sizeBytes: 1024,
      storageKey: `tenants/${tenant.id}/employees/${employee.id}/${randomUUID()}`,
      status: "clean",
      expiresOn: new Date("2099-12-31T00:00:00.000Z"),
      uploadedBy: user.id,
    },
  });
  const documentReminder = await ownerPrisma.documentReminder.create({ data: { tenantId: tenant.id, documentId: document.id, leadDays: 30 } });
  const device = await ownerPrisma.device.create({
    data: { serialNumber: `SN-${tag.toUpperCase()}`, label: `Device ${tag}`, tenantId: tenant.id },
  });
  const deviceUserMap = await ownerPrisma.deviceUserMap.create({
    data: { tenantId: tenant.id, deviceId: device.id, deviceUserId: `dev-${tag}`, employeeId: employee.id },
  });
  const punchLog = await ownerPrisma.punchLog.create({
    data: { tenantId: tenant.id, deviceId: device.id, deviceUserId: `dev-${tag}`, punchedAt: new Date() },
  });
  const attendanceDay = await ownerPrisma.attendanceDay.create({
    data: {
      tenantId: tenant.id,
      employeeId: employee.id,
      date: new Date("2025-03-03T00:00:00.000Z"),
      status: "present",
      shiftId: shift.id,
    },
  });
  // Spec 52-56 attendance tables (one row each, so the isolation suite can prove each is tenant-scoped).
  const punchLocation = await ownerPrisma.punchLocation.create({
    data: { tenantId: tenant.id, punchId: punchLog.id, latitude: 12.9716, longitude: 77.5946, accuracyMeters: 12, distanceMeters: 40, result: "inside" },
  });
  const punchReview = await ownerPrisma.punchReview.create({
    data: { tenantId: tenant.id, punchId: punchLog.id, reviewerUserId: user.id, note: `Seed review ${tag}` },
  });
  const locationAcknowledgement = await ownerPrisma.locationAcknowledgement.create({
    data: { tenantId: tenant.id, employeeId: employee.id, noticeVersion: 1 },
  });
  const attendanceDayRevision = await ownerPrisma.attendanceDayRevision.create({
    data: { tenantId: tenant.id, dayId: attendanceDay.id, reason: "seed", after: { status: "present" } },
  });
  const attendanceRegularization = await ownerPrisma.attendanceRegularization.create({
    data: { tenantId: tenant.id, employeeId: employee.id, date: new Date("2025-03-04T00:00:00.000Z"), kind: "missing_out", reason: `Seed request ${tag}` },
  });
  const postLockAdjustment = await ownerPrisma.postLockAdjustment.create({
    data: {
      tenantId: tenant.id, periodLockId: periodLock.id, attendanceDayId: attendanceDay.id,
      beforePayableFraction: 1, afterPayableFraction: 0, beforeLopFraction: 0, afterLopFraction: 1,
      beforeStatus: "present", afterStatus: "absent", payableDelta: -1, lopDelta: 1, reason: `Seed adjustment ${tag}`, createdBy: user.id,
    },
  });
  const attendanceLockDay = await ownerPrisma.attendanceLockDay.create({
    data: {
      tenantId: tenant.id, periodLockId: periodLock.id, attendanceDayId: attendanceDay.id, employeeId: employee.id,
      date: new Date("2025-03-03T00:00:00.000Z"), status: "present", payableFraction: 1, lopFraction: 0,
    },
  });
  const attendanceErrorReport = await ownerPrisma.attendanceErrorReport.create({
    data: { tenantId: tenant.id, employeeId: employee.id, attendanceDayId: attendanceDay.id, reason: `Seed report ${tag}` },
  });
  const attendanceNoticeClaim = await ownerPrisma.attendanceNoticeClaim.create({
    data: { tenantId: tenant.id, employeeId: employee.id, date: new Date("2025-03-03T00:00:00.000Z"), type: "NT-07" },
  });
  const leaveRequest = await ownerPrisma.leaveRequest.create({
    data: {
      tenantId: tenant.id,
      employeeId: employee.id,
      leaveType: `Casual ${tag}`,
      fromDate: new Date("2025-04-01T00:00:00.000Z"),
      toDate: new Date("2025-04-02T00:00:00.000Z"),
      days: 2,
    },
  });
  const leaveType = await ownerPrisma.leaveType.create({
    data: { tenantId: tenant.id, code: `LV_${tag.slice(0, 12).toUpperCase()}`, name: `Leave ${tag}`, category: "other", paid: true, unit: "day" },
  });
  const leaveLedgerEntry = await ownerPrisma.leaveLedgerEntry.create({
    data: { tenantId: tenant.id, employeeId: employee.id, leaveTypeId: leaveType.id, leaveYear: 2025,
      effectiveDate: new Date("2025-04-01T00:00:00.000Z"), amount: "12.00", kind: "opening",
      reason: "Tenant isolation fixture", sourceType: "test_fixture", sourceId: tag,
      idempotencyKey: `fixture:${tag}:leave`, createdBy: user.id },
  });
  const auditLog = await ownerPrisma.auditLog.create({
    data: {
      tenantId: tenant.id,
      actorUserId: user.id,
      action: "seed.marker",
      recordType: "Employee",
      recordId: employee.id,
      diff: { marker: { from: null, to: tag } },
    },
  });
  const invoice = await ownerPrisma.invoice.create({
    data: {
      tenantId: tenant.id,
      number: `INV-${tag}`,
      periodFrom: new Date("2025-01-01T00:00:00.000Z"),
      periodTo: new Date("2025-01-31T00:00:00.000Z"),
      amount: 100,
    },
  });

  // An approval (spec 37): a chain, and a request from the seeded employee waiting on the seeded user. Rows only — the
  // engine is not involved, so the source type needs no handler. The request is the employee's own record, so the
  // user (the employee's login) is both requester and approver: never what the engine would route, and harmless here.
  const approvalChain = await ownerPrisma.approvalChain.create({
    data: {
      tenantId: tenant.id,
      requestType: "seed_marker",
      version: 1,
      steps: [{ kind: "reporting_manager" }],
      status: "active",
      effectiveFrom: new Date("2025-01-01T00:00:00.000Z"),
      changeReason: `Seed ${tag}`,
      createdBy: user.id,
    },
  });
  const approvalRequest = await ownerPrisma.approvalRequest.create({
    data: {
      tenantId: tenant.id,
      requestType: "seed_marker",
      sourceType: "seed_marker",
      sourceId: `seed-${tag}`,
      requesterEmployeeId: employee.id,
      requesterUserId: user.id,
      chainId: approvalChain.id,
      chainVersion: 1,
      chainSnapshot: [{ kind: "reporting_manager" }],
      payload: { marker: tag },
    },
  });
  const approvalStep = await ownerPrisma.approvalStep.create({
    data: {
      tenantId: tenant.id,
      requestId: approvalRequest.id,
      round: 1,
      index: 0,
      kind: "reporting_manager",
      status: "pending",
      resolvedApproverUserId: user.id,
      resolvedApproverEmployeeId: employee.id,
      note: `Seed ${tag}`,
      activatedAt: new Date(),
    },
  });
  const profileChange = await ownerPrisma.profileChange.create({
    data: { tenantId: tenant.id, employeeId: employee.id, requesterUserId: user.id, kind: "legal_name", proposed: { name: `Changed ${tag}` }, summary: [{ label: "Legal name", from: employee.name, to: `Changed ${tag}` }] },
  });
  const resignation = await ownerPrisma.resignation.create({ data: {
    tenantId: tenant.id, employeeId: employee.id, requesterUserId: user.id,
    submittedOn: new Date("2025-01-01T00:00:00.000Z"), category: "other", reason: `Seed resignation ${tag}`,
    proposedLastWorkingDay: new Date("2025-03-01T00:00:00.000Z"), noticeLength: 59, noticeUnit: "days",
    noticeSource: "contract", status: "rejected",
  } });

  // Spec 46: a department template with a published version, the seeded employee's joining (confirmed, so the seeded
  // login keeps full access), one joining-form item, and a bundle with one task the seeded user owns.
  const onboardingTemplate = await ownerPrisma.onboardingTemplate.create({
    data: { tenantId: tenant.id, name: `Seed template ${tag}`, matchType: "department", matchId: department.id, createdBy: user.id },
  });
  const onboardingTemplateVersion = await ownerPrisma.onboardingTemplateVersion.create({
    data: {
      tenantId: tenant.id,
      templateId: onboardingTemplate.id,
      version: 1,
      status: "published",
      items: [{ key: "seed", title: `Seed item ${tag}`, description: null, owner: { type: "manager" }, dueOffsetDays: 0, reminderLeadDays: 0 }],
      changeReason: `Seed ${tag}`,
      createdBy: user.id,
      publishedBy: user.id,
      publishedAt: new Date(),
    },
  });
  const employeeJoining = await ownerPrisma.employeeJoining.create({
    data: { tenantId: tenant.id, employeeId: employee.id, status: "confirmed", confirmedAt: new Date(), confirmedBy: user.id, cancelReason: `Seed ${tag}`, createdBy: user.id },
  });
  const joiningFormItem = await ownerPrisma.joiningFormItem.create({
    data: { tenantId: tenant.id, joiningId: employeeJoining.id, employeeId: employee.id, itemKey: "personal", status: "submitted", submittedAt: new Date(), returnReason: `Seed ${tag}` },
  });
  const taskBundle = await ownerPrisma.taskBundle.create({
    data: { tenantId: tenant.id, sourceType: "onboarding", sourceId: employeeJoining.id, subjectEmployeeId: employee.id, title: `Seed bundle ${tag}`, createdBy: user.id },
  });
  const task = await ownerPrisma.task.create({
    data: {
      tenantId: tenant.id,
      bundleId: taskBundle.id,
      sourceType: "onboarding",
      sourceId: employeeJoining.id,
      itemKey: "seed",
      subjectEmployeeId: employee.id,
      title: `Seed task ${tag}`,
      ownerType: "user",
      ownerUserIds: [user.id],
      dueDate: new Date("2030-01-01T00:00:00.000Z"),
      createdBy: user.id,
    },
  });

  // Spec 48: a published 2030 calendar for the seeded branch with one optional holiday the seeded employee picked.
  const holidayCalendar = await ownerPrisma.holidayCalendar.create({
    data: { tenantId: tenant.id, name: `Seed calendar ${tag}`, year: 2030, optionalAllowance: 1, status: "published", publishedAt: new Date(), publishedBy: user.id, createdBy: user.id },
  });
  const holiday = await ownerPrisma.holiday.create({
    data: { tenantId: tenant.id, calendarId: holidayCalendar.id, date: new Date("2030-03-15T00:00:00.000Z"), name: `Seed holiday ${tag}`, kind: "optional", createdBy: user.id },
  });
  const holidayCalendarAssignment = await ownerPrisma.holidayCalendarAssignment.create({
    data: { tenantId: tenant.id, calendarId: holidayCalendar.id, branchId: branch.id, effectiveFrom: new Date("2030-01-01T00:00:00.000Z"), effectiveTo: new Date("2030-12-31T00:00:00.000Z"), active: true, createdBy: user.id },
  });
  const employeeOptionalHoliday = await ownerPrisma.employeeOptionalHoliday.create({
    data: { tenantId: tenant.id, employeeId: employee.id, holidayId: holiday.id, holidayName: holiday.name, calendarId: holidayCalendar.id, date: holiday.date, pickedBy: user.id },
  });

  // A delegation (spec 38) from the seeded user to a second login of the tenant, for a window that is always open.
  const { user: delegateUser } = await createUser(tenant, Role.Employee);
  const delegation = await ownerPrisma.delegation.create({
    data: {
      tenantId: tenant.id,
      delegatorUserId: user.id,
      delegateUserId: delegateUser.id,
      kind: "approvals",
      fromDate: new Date("2025-01-01T00:00:00.000Z"),
      toDate: new Date("2099-12-31T00:00:00.000Z"),
      reason: `Seed ${tag}`,
      createdBy: user.id,
    },
  });

  // Far in the future, so a worker another test file runs never claims it; the type is one no handler has.
  const job = await ownerPrisma.job.create({
    data: { tenantId: tenant.id, type: `seed.marker.${tag}`, payload: { marker: tag }, runAt: new Date("2100-01-01T00:00:00.000Z") },
  });
  const jobSchedule = await ownerPrisma.jobSchedule.create({
    data: { tenantId: tenant.id, type: `seed.marker.${tag}`, cron: "0 3 1 1 *", timezone: "Asia/Kolkata", enabled: false },
  });
  const importBatch = await ownerPrisma.importBatch.create({
    data: { tenantId: tenant.id, uploadedBy: user.id, kind: "employees", fileName: `seed-${tag}.csv`, fileHash: `seed-${tag}`, totalRows: 1 },
  });
  const importRow = await ownerPrisma.importRow.create({
    data: { tenantId: tenant.id, batchId: importBatch.id, rowNumber: 2, encryptedData: { ciphertext: `seed-${tag}` } },
  });

  return {
    department,
    designation,
    legalEntity,
    branch,
    costCentre,
    shift,
    shiftVersion,
    rotationPattern,
    rotationPatternStep,
    shiftAssignment,
    shiftDefault,
    rosterOverride,
    employeeGroup,
    employeeGroupMembership,
    employee,
    user,
    role,
    roleGrant,
    userRole,
    fieldGrant,
    userPermissionOverride,
    notification,
    notificationPreference,
    notificationDelivery,
    notificationTemplateOverride,
    notificationUserSetting,
    notificationDigest,
    policyVersion,
    periodLock,
    employeeEducation,
    bankAccount,
    statutoryIdentifier,
    dependentContact,
    employeeCodeCounter,
    employmentEvent,
    reportingLine,
    documentType,
    document,
    documentReminder,
    approvalChain,
    approvalRequest,
    approvalStep,
    profileChange,
    resignation,
    onboardingTemplate,
    onboardingTemplateVersion,
    employeeJoining,
    joiningFormItem,
    taskBundle,
    task,
    holidayCalendar,
    holiday,
    holidayCalendarAssignment,
    employeeOptionalHoliday,
    delegation,
    device,
    deviceUserMap,
    punchLog,
    attendanceDay,
    punchLocation,
    punchReview,
    locationAcknowledgement,
    attendanceDayRevision,
    attendanceRegularization,
    postLockAdjustment,
    attendanceLockDay,
    attendanceErrorReport,
    attendanceNoticeClaim,
    leaveRequest,
    leaveLedgerEntry,
    leaveType,
    auditLog,
    invoice,
    job,
    jobSchedule,
    importBatch,
    importRow,
  };
};

/** Every id and marker string that belongs to a tenant — anything in a response that matches is a leak. */
export const leakNeedles = (tenant: TestTenant, rows: SeededRows): string[] => [
  tenant.id,
  tenant.marker,
  ...Object.values(rows).map((row) => row.id),
];

/** A stable JSON snapshot of everything a tenant owns, to prove another tenant's request changed nothing. */
export const snapshotTenant = async (tenantId: string): Promise<string> => {
  const where = { tenantId };
  const orderBy = { id: "asc" as const };
  const [
    users,
    employees,
    departments,
    designations,
    legalEntities,
    branches,
    costCentres,
    shifts,
    devices,
    deviceUserMaps,
    punchLogs,
    attendanceDays,
    leaveRequests,
    leaveLedgerEntries,
    leaveTypes,
    auditLogs,
    invoices,
    tenantModules,
    roleDefinitions,
    roleGrants,
    userRoles,
    fieldGrants,
    jobs,
    jobSchedules,
    notifications,
    notificationPreferences,
    notificationDeliveries,
    notificationTemplateOverrides,
    notificationUserSettings,
    notificationDigests,
    policyVersions,
    employeeGroups,
    employeeGroupMemberships,
    periodLocks,
    employeeEducation,
    bankAccounts,
    statutoryIdentifiers,
    dependentContacts,
    employeeCodeCounters,
    employmentEvents,
    reportingLines,
    documentTypes,
    documents,
    documentReminders,
    approvalChains,
    approvalRequests,
    approvalSteps,
    delegations,
    tenant,
  ] = await Promise.all([
    ownerPrisma.user.findMany({ where, orderBy }),
    ownerPrisma.employee.findMany({ where, orderBy }),
    ownerPrisma.department.findMany({ where, orderBy }),
    ownerPrisma.designation.findMany({ where, orderBy }),
    ownerPrisma.legalEntity.findMany({ where, orderBy }),
    ownerPrisma.branch.findMany({ where, orderBy }),
    ownerPrisma.costCentre.findMany({ where, orderBy }),
    ownerPrisma.shift.findMany({ where, orderBy }),
    ownerPrisma.device.findMany({ where, orderBy }),
    ownerPrisma.deviceUserMap.findMany({ where, orderBy }),
    ownerPrisma.punchLog.findMany({ where, orderBy }),
    ownerPrisma.attendanceDay.findMany({ where, orderBy }),
    ownerPrisma.leaveRequest.findMany({ where, orderBy }),
    ownerPrisma.leaveLedgerEntry.findMany({ where, orderBy }),
    ownerPrisma.leaveType.findMany({ where, orderBy }),
    ownerPrisma.auditLog.findMany({ where, orderBy }),
    ownerPrisma.invoice.findMany({ where, orderBy }),
    ownerPrisma.tenantModule.findMany({ where, orderBy }),
    ownerPrisma.roleDefinition.findMany({ where, orderBy }),
    ownerPrisma.roleGrant.findMany({ where, orderBy }),
    ownerPrisma.userRole.findMany({ where, orderBy }),
    ownerPrisma.fieldGrant.findMany({ where, orderBy }),
    ownerPrisma.job.findMany({ where, orderBy }),
    ownerPrisma.jobSchedule.findMany({ where, orderBy }),
    ownerPrisma.notification.findMany({ where, orderBy }),
    ownerPrisma.notificationPreference.findMany({ where, orderBy }),
    ownerPrisma.notificationDelivery.findMany({ where, orderBy }),
    ownerPrisma.notificationTemplateOverride.findMany({ where, orderBy }),
    ownerPrisma.notificationUserSetting.findMany({ where, orderBy }),
    ownerPrisma.notificationDigest.findMany({ where, orderBy }),
    ownerPrisma.policyVersion.findMany({ where, orderBy }),
    ownerPrisma.employeeGroup.findMany({ where, orderBy }),
    ownerPrisma.employeeGroupMembership.findMany({ where, orderBy }),
    ownerPrisma.periodLock.findMany({ where, orderBy }),
    ownerPrisma.employeeEducation.findMany({ where, orderBy }),
    ownerPrisma.bankAccount.findMany({ where, orderBy }),
    ownerPrisma.statutoryIdentifier.findMany({ where, orderBy }),
    ownerPrisma.dependentContact.findMany({ where, orderBy }),
    ownerPrisma.employeeCodeCounter.findMany({ where, orderBy }),
    ownerPrisma.employmentEvent.findMany({ where, orderBy }),
    ownerPrisma.reportingLine.findMany({ where, orderBy }),
    ownerPrisma.documentType.findMany({ where, orderBy }),
    ownerPrisma.document.findMany({ where, orderBy }),
    ownerPrisma.documentReminder.findMany({ where, orderBy }),
    ownerPrisma.approvalChain.findMany({ where, orderBy }),
    ownerPrisma.approvalRequest.findMany({ where, orderBy }),
    ownerPrisma.approvalStep.findMany({ where, orderBy }),
    ownerPrisma.delegation.findMany({ where, orderBy }),
    ownerPrisma.tenant.findUnique({ where: { id: tenantId } }),
  ]);
  return JSON.stringify({
    tenant,
    users,
    employees,
    departments,
    designations,
    legalEntities,
    branches,
    costCentres,
    shifts,
    devices,
    deviceUserMaps,
    punchLogs,
    attendanceDays,
    leaveRequests,
    leaveLedgerEntries,
    leaveTypes,
    auditLogs,
    invoices,
    tenantModules,
    roleDefinitions,
    roleGrants,
    userRoles,
    fieldGrants,
    jobs,
    jobSchedules,
    notifications,
    notificationPreferences,
    notificationDeliveries,
    notificationTemplateOverrides,
    notificationUserSettings,
    notificationDigests,
    policyVersions,
    employeeGroups,
    employeeGroupMemberships,
    periodLocks,
    employeeEducation,
    bankAccounts,
    statutoryIdentifiers,
    dependentContacts,
    employeeCodeCounters,
    employmentEvents,
    reportingLines,
    documentTypes,
    documents,
    documentReminders,
    approvalChains,
    approvalRequests,
    approvalSteps,
    delegations,
  });
};

/**
 * Ledger rows have no foreign keys, so a cleanup that cannot get its lock (a stuck session elsewhere) must not
 * stop the rest of the cleanup; the global teardown's TRUNCATE removes whatever is left.
 */
const tryDeleteLedgerRows: typeof deleteLedgerRows = async (table, remove) => {
  try {
    await deleteLedgerRows(table, remove);
  } catch (err) {
    const firstLine = (err as Error).message.split(/\r?\n/)[0];
    console.warn(`[integration] could not clear ${table} rows (left for the teardown truncate): ${firstLine}`);
  }
};

/**
 * Spec 49: shift versions, started assignments, defaults and published rotations are never deleted (database triggers).
 * The cleanup lifts those triggers for its own transaction only, as `deleteLedgerRows` does for the ledgers, and removes
 * the tenants' roster rows in foreign-key order. Best effort: the global teardown's TRUNCATE removes whatever is left.
 */
const ROSTER_GUARDS = [
  ["ShiftAssignment", "ShiftAssignment_guard"],
  ["ShiftDefault", "ShiftDefault_guard"],
  ["RotationPatternStep", "RotationPatternStep_guard"],
  ["RotationPattern", "RotationPattern_guard"],
  ["ShiftVersion", "ShiftVersion_guard"],
] as const;
const tryDeleteRosterRows = async (where: { tenantId: { in: string[] } }): Promise<void> => {
  try {
    await ownerPrisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
        for (const [table, trigger] of ROSTER_GUARDS) await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`);
        await tx.rosterOverride.deleteMany({ where });
        await tx.shiftAssignment.deleteMany({ where });
        await tx.shiftDefault.deleteMany({ where });
        await tx.rotationPatternStep.deleteMany({ where });
        await tx.rotationPattern.deleteMany({ where });
        await tx.shiftVersion.deleteMany({ where });
        await tx.shift.deleteMany({ where });
        for (const [table, trigger] of ROSTER_GUARDS) await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`);
      },
      { timeout: 30_000, maxWait: 30_000 },
    );
  } catch (err) {
    console.warn(`[integration] could not clear roster rows (left for the teardown truncate): ${String((err as Error).message).slice(0, 200)}`);
  }
};

/**
 * Specs 52-56: day revisions and lock baselines are append-only (database triggers). As for the roster, the cleanup lifts
 * those triggers for its own transaction only and removes the attendance child rows before punches and days.
 * Best effort: the global teardown's TRUNCATE removes whatever is left.
 */
const ATTENDANCE_GUARDS = [
  ["AttendanceDayRevision", "attendance_revision_no_change"],
  ["AttendanceLockDay", "attendance_lock_day_no_change"],
] as const;
const tryDeleteAttendanceRows = async (where: { tenantId: { in: string[] } }): Promise<void> => {
  try {
    await ownerPrisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
        for (const [table, trigger] of ATTENDANCE_GUARDS) await tx.$executeRawUnsafe(`ALTER TABLE "${table}" DISABLE TRIGGER "${trigger}"`);
        await tx.punchLocation.deleteMany({ where });
        await tx.punchReview.deleteMany({ where });
        await tx.locationAcknowledgement.deleteMany({ where });
        await tx.attendanceNoticeClaim.deleteMany({ where });
        await tx.attendanceErrorReport.deleteMany({ where });
        await tx.attendanceRegularization.deleteMany({ where });
        await tx.postLockAdjustment.deleteMany({ where });
        await tx.attendanceLockDay.deleteMany({ where });
        await tx.attendanceDayRevision.deleteMany({ where });
        for (const [table, trigger] of ATTENDANCE_GUARDS) await tx.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE TRIGGER "${trigger}"`);
      },
      { timeout: 30_000, maxWait: 30_000 },
    );
  } catch (err) {
    console.warn(`[integration] could not clear attendance rows (left for the teardown truncate): ${String((err as Error).message).slice(0, 200)}`);
  }
};

/** Best-effort removal in foreign-key order. The global teardown truncate is the backstop. */
export const deleteTenants = async (tenantIds: readonly string[]): Promise<void> => {
  if (tenantIds.length === 0) return;
  const where = { tenantId: { in: [...tenantIds] } };
  const users = await ownerPrisma.user.findMany({ where, select: { id: true } });
  const userIds = users.map((user) => user.id);

  await tryDeleteAttendanceRows(where);
  await tryDeleteLedgerRows("PunchLog", (tx) => tx.punchLog.deleteMany({ where }));
  await tryDeleteLedgerRows("LeaveLedgerEntry", (tx) => tx.leaveLedgerEntry.deleteMany({ where }));
  await ownerPrisma.job.deleteMany({ where });
  await ownerPrisma.jobSchedule.deleteMany({ where });
  await ownerPrisma.importBatch.deleteMany({ where });
  await ownerPrisma.deviceUserMap.deleteMany({ where });
  await ownerPrisma.attendanceDay.deleteMany({ where });
  await ownerPrisma.leaveRequest.deleteMany({ where });
  await ownerPrisma.leaveType.deleteMany({ where });
  await tryDeleteRosterRows(where);
  await ownerPrisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
  await ownerPrisma.passwordResetToken.deleteMany({ where: { userId: { in: userIds } } });
  await ownerPrisma.mfaChallenge.deleteMany({ where: { userId: { in: userIds } } });
  await ownerPrisma.mfaRecoveryCode.deleteMany({ where: { userId: { in: userIds } } });
  await ownerPrisma.mfaFactor.deleteMany({ where: { userId: { in: userIds } } });
  await tryDeleteLedgerRows("AuditLog", (tx) =>
    tx.auditLog.deleteMany({ where: { OR: [{ tenantId: { in: [...tenantIds] } }, { actorUserId: { in: userIds } }] } }),
  );
  await ownerPrisma.notificationDelivery.deleteMany({ where });
  await ownerPrisma.notificationDigest.deleteMany({ where });
  await ownerPrisma.notificationUserSetting.deleteMany({ where });
  await ownerPrisma.notification.deleteMany({ where });
  await ownerPrisma.notificationPreference.deleteMany({ where });
  await ownerPrisma.notificationTemplateOverride.deleteMany({ where });
  await ownerPrisma.policyVersion.deleteMany({ where });
  await ownerPrisma.periodLock.deleteMany({ where });
  await ownerPrisma.fieldGrant.deleteMany({ where });
  // Spec 78: append-only like the ledgers; before users (same-tenant foreign key).
  await tryDeleteLedgerRows("UserPermissionOverride", (tx) => tx.userPermissionOverride.deleteMany({ where }));
  await ownerPrisma.userRole.deleteMany({ where });
  await ownerPrisma.roleGrant.deleteMany({ where });
  await ownerPrisma.roleDefinition.deleteMany({ where });
  await ownerPrisma.delegation.deleteMany({ where });
  // Decision OWN-1: the tenant points at its owner's login (and an older tenant at its legacy owner record) with restrict
  // foreign keys; the schema owner may clear them (the trigger refuses only the runtime tenant role).
  await ownerPrisma.tenant.updateMany({ where: { id: { in: [...tenantIds] } }, data: { ownerUserId: null, legacyOwnerEmployeeId: null } });
  await ownerPrisma.user.deleteMany({ where });
  await ownerPrisma.employeeEducation.deleteMany({ where });
  await ownerPrisma.bankAccount.deleteMany({ where });
  await ownerPrisma.statutoryIdentifier.deleteMany({ where });
  await ownerPrisma.dependentContact.deleteMany({ where });
  await ownerPrisma.employeeCodeCounter.deleteMany({ where });
  // Spec 46: tasks before their bundles, form items before their joinings, versions before their templates.
  await ownerPrisma.task.deleteMany({ where });
  await ownerPrisma.taskBundle.deleteMany({ where });
  await ownerPrisma.joiningFormItem.deleteMany({ where });
  await ownerPrisma.employeeJoining.deleteMany({ where });
  await ownerPrisma.onboardingTemplateVersion.deleteMany({ where });
  await ownerPrisma.onboardingTemplate.deleteMany({ where });
  // Spec 48: picks and assignments before calendars and holidays, and all of them before employees and branches.
  await ownerPrisma.employeeOptionalHoliday.deleteMany({ where });
  await ownerPrisma.holidayCalendarAssignment.deleteMany({ where });
  await ownerPrisma.holiday.deleteMany({ where });
  await ownerPrisma.holidayCalendar.deleteMany({ where });
  await ownerPrisma.employmentEvent.deleteMany({ where });
  await ownerPrisma.reportingLine.deleteMany({ where });
  await ownerPrisma.documentReminder.deleteMany({ where });
  await ownerPrisma.document.deleteMany({ where });
  await ownerPrisma.documentType.deleteMany({ where });
  await ownerPrisma.approvalStep.deleteMany({ where });
  await ownerPrisma.approvalRequest.deleteMany({ where });
  await ownerPrisma.profileChange.deleteMany({ where });
  await ownerPrisma.resignation.deleteMany({ where });
  await ownerPrisma.approvalChain.deleteMany({ where });
  // Spec 50: retain group history during normal app use; integration cleanup removes memberships
  // first so employee and tenant fixture cleanup still respects the restrictive foreign keys.
  await ownerPrisma.employeeGroupMembership.deleteMany({ where });
  await ownerPrisma.employeeGroup.deleteMany({ where });
  await ownerPrisma.department.updateMany({ where, data: { headEmployeeId: null } });
  await ownerPrisma.employee.updateMany({ where, data: { managerId: null } });
  await ownerPrisma.employee.deleteMany({ where });
  await ownerPrisma.branch.deleteMany({ where });
  await ownerPrisma.costCentre.deleteMany({ where });
  await ownerPrisma.legalEntity.deleteMany({ where });
  await ownerPrisma.department.deleteMany({ where });
  await ownerPrisma.designation.deleteMany({ where });
  await ownerPrisma.device.deleteMany({ where });
  await ownerPrisma.invoice.deleteMany({ where });
  await ownerPrisma.tenantModule.deleteMany({ where });
  await ownerPrisma.tenant.deleteMany({ where: { id: { in: [...tenantIds] } } });
};

/** Call from `afterAll`: removes every tenant and platform admin this file created, then disconnects. */
export const cleanupCreated = async (): Promise<void> => {
  try {
    const platformIds = [...created.platformUserIds];
    await deleteTenants([...created.tenantIds]);
    if (platformIds.length > 0) {
      await ownerPrisma.refreshToken.deleteMany({ where: { userId: { in: platformIds } } });
      await ownerPrisma.passwordResetToken.deleteMany({ where: { userId: { in: platformIds } } });
      await ownerPrisma.mfaChallenge.deleteMany({ where: { userId: { in: platformIds } } });
      await ownerPrisma.mfaRecoveryCode.deleteMany({ where: { userId: { in: platformIds } } });
      await ownerPrisma.mfaFactor.deleteMany({ where: { userId: { in: platformIds } } });
      await tryDeleteLedgerRows("AuditLog", (tx) => tx.auditLog.deleteMany({ where: { actorUserId: { in: platformIds } } }));
      await ownerPrisma.user.deleteMany({ where: { id: { in: platformIds } } });
    }
    created.tenantIds.clear();
    created.platformUserIds.clear();
  } finally {
    await ownerPrisma.$disconnect();
  }
};

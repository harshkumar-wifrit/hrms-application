// The employee record beyond the directory fields (spec 34, EMP-001/003/005/006; PRD §11).
//
// Reading: one employee, shaped for the viewer. A section the viewer may not see is ABSENT from the JSON — the key, not
// an empty value — and protected values leave only through spec 27's `shapeFields` (full or masked by role, with a
// `sensitive.read` row for every unmasked read) or `maskProtectedFields` (an employee's own bank and identity numbers,
// masked by rule). Writing: each section saves on its own route, in its own transaction, with its own audit row, and a
// save that changes nothing writes nothing. Every audit row is recorded against the Employee, so the record's Audit tab
// shows the whole trail.
import { assertMayChangeEmployeeAccount, mayChangeEmployeeAccount } from "../../lib/access/target-protection.js";
import {
  EDUCATION_LEVEL_LABELS,
  STATUTORY_ID_LABELS,
  addressSchema,
  statutoryIdError,
  type BankAccountCreateInput,
  type BankAccountItem,
  type BankAccountUpdateInput,
  type DependentItem,
  type DependentsInput,
  type EducationInput,
  type EducationItem,
  type EmergencyContactItem,
  type EmergencyContactsInput,
  type EmployeeAddress,
  type EmployeeDetail,
  type EmployeeEditCapabilities,
  type EmployeePersonal,
  type EmployeePersonalInput,
  type FieldGroup,
  type FieldVisibility,
  type Gender,
  type MaritalStatus,
  type StatutoryIdInput,
  type StatutoryIdItem,
  type StatutoryIdType,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { can, resolvedGrant, type Access, type Permission } from "../../lib/access/rbac.js";
import { canReachEmployee, resolveVisibleEmployeeIds } from "../../lib/access/scope.js";
import { presentManagerRef } from "../../lib/access/ownership.js";
import { maskPersonalProfile } from "./employee-personal-mask.js";
import { decryptField, encryptField, type EncryptedField } from "../../lib/field-protection/field-encryption.js";
import { fieldKeyProvider, hashField } from "../../lib/field-protection/field-encryption-provider.js";
import {
  loadActiveFieldGrantGroups,
  maskProtectedFields,
  recordSensitiveRead,
  requireFieldAccess,
  resolveFieldAccessLevel,
  shapeFields,
  type SensitiveReadEvent,
} from "../../lib/field-protection/field-protection.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { checkContactDuplicates, maskPersonName } from "./employee-duplicates.js";
import { BANK_ACCOUNT_FIELDS, DEPENDENT_FIELDS, DISABILITY_FIELDS, STATUTORY_ID_FIELDS } from "./employee-record-fields.js";
import { EMPLOYEE_INCLUDE, toItem } from "./employee-service.js";

export type RecordContext = { tenantId: string; actorUserId: string; access: Access };

const toDateOnly = (date: Date): string => date.toISOString().slice(0, 10);
const fromDateOnly = (value: string): Date => new Date(`${value}T00:00:00.000Z`);
const optionalDate = (date: Date | null): string | null => (date ? toDateOnly(date) : null);

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Employee not found");

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// ─── Encryption ─────────────────────────────────────────────────────────────────────────────────

type EncryptedColumn = { table: "BankAccount"; column: "accountNumber" | "ifsc" } | { table: "StatutoryIdentifier"; column: "value" };

const seal = (tenantId: string, where: EncryptedColumn, plaintext: string): Prisma.InputJsonValue =>
  encryptField(plaintext, { ...where, tenantId }, fieldKeyProvider) as unknown as Prisma.InputJsonValue;

const unseal = (tenantId: string, where: EncryptedColumn, stored: Prisma.JsonValue): string =>
  decryptField(stored as unknown as EncryptedField, { ...where, tenantId }, fieldKeyProvider);

const lastFour = (value: string): string => value.slice(-4);

/**
 * A protected value's entry in an audit diff. `writeAudit` turns both sides into "[protected]" because the names are
 * registered (employee-record-fields.ts); passing markers instead of the values keeps plaintext out of the call
 * entirely, so not even a name that someone forgot to register could store one.
 */
const protectedChange = (hadValue: boolean): { from: string | null; to: string } => ({
  from: hadValue ? "previous value" : null,
  to: "new value",
});

// ─── Row → item ─────────────────────────────────────────────────────────────────────────────────

const DETAIL_INCLUDE = {
  ...EMPLOYEE_INCLUDE,
  education: { orderBy: [{ yearTo: { sort: "desc", nulls: "first" } }, { createdAt: "asc" }] },
  dependentContacts: { orderBy: { createdAt: "asc" } },
  bankAccounts: { orderBy: [{ isPrimary: "desc" }, { effectiveFrom: "desc" }, { createdAt: "desc" }] },
  statutoryIds: { orderBy: { type: "asc" } },
} as const satisfies Prisma.EmployeeInclude;

type DetailRow = Prisma.EmployeeGetPayload<{ include: typeof DETAIL_INCLUDE }>;

const PERSONAL_SELECT = {
  phone: true,
  dateOfBirth: true,
  gender: true,
  personalEmail: true,
  maritalStatus: true,
  nationality: true,
  fatherName: true,
  currentAddress: true,
  permanentAddress: true,
} as const satisfies Prisma.EmployeeSelect;

type PersonalRow = Prisma.EmployeeGetPayload<{ select: typeof PERSONAL_SELECT }>;

/** Always the same key order, so two addresses compare equal exactly when every part does. */
const canonicalAddress = (address: EmployeeAddress | null): EmployeeAddress | null =>
  address
    ? {
        line1: address.line1,
        line2: address.line2 ?? null,
        city: address.city,
        state: address.state,
        postalCode: address.postalCode,
        country: address.country,
      }
    : null;

const parseAddress = (value: Prisma.JsonValue): EmployeeAddress | null => {
  const parsed = addressSchema.safeParse(value);
  return parsed.success ? canonicalAddress(parsed.data) : null;
};

export const toPersonal = (row: PersonalRow): EmployeePersonal => ({
  dateOfBirth: optionalDate(row.dateOfBirth),
  gender: row.gender as Gender | null,
  personalEmail: row.personalEmail,
  maritalStatus: row.maritalStatus as MaritalStatus | null,
  nationality: row.nationality,
  fatherName: row.fatherName,
  currentAddress: parseAddress(row.currentAddress),
  permanentAddress: parseAddress(row.permanentAddress),
});

const toEducation = (row: DetailRow["education"][number]): EducationItem => ({
  id: row.id,
  level: row.level as EducationItem["level"],
  institution: row.institution,
  field: row.field,
  yearFrom: row.yearFrom,
  yearTo: row.yearTo,
  grade: row.grade,
});

type ContactRow = DetailRow["dependentContacts"][number];

const toEmergencyContact = (row: ContactRow): EmergencyContactItem => ({
  id: row.id,
  name: row.name,
  relationship: row.relationship,
  phone: row.phone,
});

const toDependent = (row: ContactRow): DependentItem => ({
  id: row.id,
  name: row.name,
  relationship: row.relationship,
  phone: row.phone,
  dateOfBirth: optionalDate(row.dateOfBirth),
  isMedicalRelevant: row.isMedicalRelevant,
});

const toBankAccount = (tenantId: string, row: DetailRow["bankAccounts"][number]): BankAccountItem => ({
  id: row.id,
  accountNumber: unseal(tenantId, { table: "BankAccount", column: "accountNumber" }, row.accountNumber),
  ifsc: unseal(tenantId, { table: "BankAccount", column: "ifsc" }, row.ifsc),
  accountLast4: row.accountLast4,
  bankName: row.bankName,
  holderName: row.holderName,
  isPrimary: row.isPrimary,
  status: row.status,
  effectiveFrom: toDateOnly(row.effectiveFrom),
  bankBranch: row.bankBranch,
  bankBranchAddress: row.bankBranchAddress,
  accountType: row.accountType,
});

const toStatutoryId = (tenantId: string, row: DetailRow["statutoryIds"][number]): StatutoryIdItem => ({
  id: row.id,
  type: row.type,
  idNumber: unseal(tenantId, { table: "StatutoryIdentifier", column: "value" }, row.value),
  last4: row.last4,
  expiresOn: optionalDate(row.expiresOn),
});

// ─── Reading ────────────────────────────────────────────────────────────────────────────────────

type ProtectedGroup = Extract<FieldGroup, "bank" | "statutory_id" | "medical">;

/**
 * How a protected section reaches this viewer:
 *   absent  — not in the response at all;
 *   role    — through `shapeFields`, which masks or shows it by the viewer's grants and records unmasked reads;
 *   masked  — the viewer's own bank or identity numbers: always the last four, by rule;
 *   own     — the viewer's own dependents: shown, and not recorded as a sensitive read of someone else's data.
 */
type SectionAccess = { kind: "absent" } | { kind: "role"; visibility: FieldVisibility } | { kind: "masked" } | { kind: "own" };

/** What an employee sees of their own protected sections when no role gives them more. */
const OWN_RECORD_FLOOR: Record<ProtectedGroup, "masked" | "own"> = { bank: "masked", statutory_id: "masked", medical: "own" };

const sectionAccess = async (
  access: Access,
  activeGrants: ReadonlySet<FieldGroup>,
  group: ProtectedGroup,
  employeeId: string,
  isSelf: boolean,
): Promise<SectionAccess> => {
  const permission = `field:${group}:read` as const;
  const hasGrant = activeGrants.has(group);
  let level = resolveFieldAccessLevel(can(access, permission), hasGrant);
  // A role grant narrower than "all" (a department, the reporting chain) reaches only the employees it covers.
  if (level === "full" && !hasGrant && !(await canReachEmployee(tenantPrisma, access, permission, employeeId))) level = "absent";

  const floor = isSelf ? OWN_RECORD_FLOOR[group] : null;
  if (level === "full") return { kind: "role", visibility: "full" };
  if (level === "masked") return floor === "own" ? { kind: "own" } : { kind: "role", visibility: "masked" };
  if (floor === "own") return { kind: "own" };
  if (floor === "masked") return { kind: "masked" };
  return { kind: "absent" };
};

const visibilityOf = (section: SectionAccess): FieldVisibility | undefined => {
  if (section.kind === "role") return section.visibility;
  if (section.kind === "masked") return "masked";
  if (section.kind === "own") return "full";
  return undefined;
};

const reaches = (tx: Pick<TenantTransactionClient, "employee" | "reportingLine" | "tenant">, access: Access, permission: Permission, id: string): Promise<boolean> =>
  canReachEmployee(tx, access, permission, id);

export const editCapabilities = async (access: Access, id: string): Promise<EmployeeEditCapabilities> => {
  // PLT-004: a protected administrator's record is editable only by someone with authority over them (display; writes re-check).
  const mayChange = await mayChangeEmployeeAccount(tenantPrisma, access.userId, id);
  const [core, notice, dependents, bank, statutory] = await Promise.all([
    reaches(tenantPrisma, access, "employee:write", id),
    // The contract notice override is its own authority (`resignation:manage`); never one's own contract term.
    reaches(tenantPrisma, access, "resignation:manage", id).then((ok) => ok && access.employeeId !== id),
    reaches(tenantPrisma, access, "field:medical:write", id),
    reaches(tenantPrisma, access, "field:bank:write", id),
    reaches(tenantPrisma, access, "field:statutory_id:write", id),
  ]);
  if (!mayChange) return { core: false, notice: false, personal: false, education: false, emergencyContacts: false, dependents: false, bank: false, statutory: false };
  return { core, notice, personal: core, education: core, emergencyContacts: core, dependents, bank, statutory };
};

/**
 * One employee as `ctx.access` may see them. 404 — not 403 — for an id outside the caller's reach, another tenant's
 * included. Unlike the directory, `employee:read` at `self` opens the caller's own record here (and only that one).
 */
export const getEmployeeDetail = async (id: string, ctx: RecordContext): Promise<EmployeeDetail> => {
  const { access } = ctx;
  const visible = await resolveVisibleEmployeeIds(access, "employee:read", { includeSelf: true });
  if (visible && !visible.includes(id)) throw notFound();

  const row = await tenantPrisma.employee.findUnique({ where: { id }, include: DETAIL_INCLUDE });
  if (!row) throw notFound();

  const isSelf = access.employeeId === id;
  const activeGrants = await loadActiveFieldGrantGroups(tenantPrisma, access.userId);
  const [seesPersonal, bank, statutory, medical, canEdit] = await Promise.all([
    reaches(tenantPrisma, access, "employee:read-personal", id),
    sectionAccess(access, activeGrants, "bank", id, isSelf),
    sectionAccess(access, activeGrants, "statutory_id", id, isSelf),
    sectionAccess(access, activeGrants, "medical", id, isSelf),
    editCapabilities(access, id),
  ]);

  // One `sensitive.read` attempt per group per response: the recorder throttles across requests, this across items.
  const recorded = new Set<FieldGroup>();
  const onSensitiveRead = async (event: SensitiveReadEvent): Promise<void> => {
    if (recorded.has(event.group)) return;
    recorded.add(event.group);
    await recordSensitiveRead(event);
  };
  const shapeContext = { actorUserId: access.userId, tenantId: ctx.tenantId, recordType: "Employee", recordId: id };

  const item = toItem(row);
  const detail: EmployeeDetail = {
    ...item,
    // Decision OWN-9: a reporting line to the owner's legacy record is shown as the owner, with no profile to open.
    manager: await presentManagerRef(tenantPrisma, item.manager),
    fieldVisibility: {},
    canEdit,
    isSelf,
  };

  if (seesPersonal) {
    detail.personal = toPersonal(row);
    detail.education = row.education.map(toEducation);
    detail.emergencyContacts = row.dependentContacts.filter((contact) => contact.kind === "emergency").map(toEmergencyContact);
  } else if (resolvedGrant(access, "employee:read-personal").masked) {
    // Spec 42 (D3a): `masked` shows that the personal profile exists, redacted, on every record the caller reads. Education
    // and emergency contacts are not returned at this level at all. Full values need a grant that reaches the employee.
    detail.personal = maskPersonalProfile(toPersonal(row));
  }

  if (bank.kind !== "absent") {
    const items = row.bankAccounts.map((account) => toBankAccount(ctx.tenantId, account));
    detail.bankAccounts =
      bank.kind === "role"
        ? await Promise.all(items.map((item) => shapeFields(item, BANK_ACCOUNT_FIELDS, access, activeGrants, shapeContext, onSensitiveRead)))
        : items.map((item) => maskProtectedFields(item, BANK_ACCOUNT_FIELDS));
    detail.fieldVisibility.bank = visibilityOf(bank);
  }

  if (statutory.kind !== "absent") {
    const items = row.statutoryIds.map((identifier) => toStatutoryId(ctx.tenantId, identifier));
    detail.statutoryIds =
      statutory.kind === "role"
        ? await Promise.all(items.map((item) => shapeFields(item, STATUTORY_ID_FIELDS, access, activeGrants, shapeContext, onSensitiveRead)))
        : items.map((item) => maskProtectedFields(item, STATUTORY_ID_FIELDS));
    detail.fieldVisibility.statutory_id = visibilityOf(statutory);
  }

  if (medical.kind !== "absent") {
    const section = { dependents: row.dependentContacts.filter((contact) => contact.kind === "dependent").map(toDependent) };
    const disability = { disabilityStatus: row.disabilityStatus };
    // An empty list or an unset value is nothing to read, so it records nothing either.
    const shaped =
      medical.kind === "role" && section.dependents.length > 0
        ? await shapeFields(section, DEPENDENT_FIELDS, access, activeGrants, shapeContext, onSensitiveRead)
        : section;
    const shapedDisability =
      medical.kind === "role" && disability.disabilityStatus !== null
        ? await shapeFields(disability, DISABILITY_FIELDS, access, activeGrants, shapeContext, onSensitiveRead)
        : disability;
    detail.dependents = shaped.dependents;
    // Absent when no value is recorded (or the viewer may not see one): nothing to show is nothing to read.
    if (shapedDisability.disabilityStatus !== null) detail.disabilityStatus = shapedDisability.disabilityStatus;
    detail.fieldVisibility.medical = visibilityOf(medical);
  }

  return detail;
};

// ─── Writing: shared ────────────────────────────────────────────────────────────────────────────

/**
 * 404 when the caller cannot see the employee at all (another tenant's id included — the scoped client turns it into
 * null); 403 when they can see them but `permission` does not reach them. Runs inside the section's transaction.
 */
export const assertSectionWritable = async (tx: TenantTransactionClient, ctx: RecordContext, id: string, permission: Permission): Promise<void> => {
  const visible = await reaches(tx, ctx.access, "employee:read", id);
  const exists = visible && (await tx.employee.findUnique({ where: { id }, select: { id: true } })) !== null;
  if (!exists) throw notFound();
  if (!(await reaches(tx, ctx.access, permission, id))) {
    throw new AppError(403, "FORBIDDEN", "You do not have permission to change this part of the record");
  }
  // PLT-004: a protected administrator's record is changed only by someone with authority over them, whatever the section.
  await assertMayChangeEmployeeAccount(tx, ctx, id);
};

/**
 * A route dedicated to one protected group refuses a caller without its write permission with a 403 and a
 * `sensitive.denied` row (spec 27), committed before the refusal. A `FieldGrant` lifts reads only (spec 27 decision 3),
 * so it is not offered here.
 */
const requireFieldWrite = (ctx: RecordContext, group: ProtectedGroup, route: string): Promise<void> =>
  requireFieldAccess({
    access: ctx.access,
    activeGrantGroups: new Set(),
    group,
    mode: "write",
    tenantId: ctx.tenantId,
    actorUserId: ctx.actorUserId,
    route,
  });

/** Who writes: enough for the audit row. The record services pass a full RecordContext; spec 40's approval handler passes the approver. */
export type WriteContext = Pick<RecordContext, "tenantId" | "actorUserId">;

const audit = (tx: TenantTransactionClient, ctx: WriteContext, id: string, action: string, diff: AuditDiff, reason?: string) =>
  writeAudit(tx, { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId, action, recordType: "Employee", recordId: id, diff, reason });

const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

// ─── Personal ───────────────────────────────────────────────────────────────────────────────────

const PERSONAL_FIELDS = ["dateOfBirth", "gender", "personalEmail", "maritalStatus", "nationality", "fatherName", "currentAddress", "permanentAddress"] as const;

export const personalFromInput = (input: EmployeePersonalInput): EmployeePersonal => ({
  dateOfBirth: input.dateOfBirth,
  gender: input.gender,
  personalEmail: input.personalEmail,
  maritalStatus: input.maritalStatus,
  nationality: input.nationality,
  fatherName: input.fatherName,
  currentAddress: canonicalAddress(input.currentAddress),
  permanentAddress: canonicalAddress(input.permanentAddress),
});

export const diffPersonal = (before: EmployeePersonal, after: EmployeePersonal): AuditDiff => {
  const diff: AuditDiff = {};
  for (const field of PERSONAL_FIELDS) {
    if (!same(before[field], after[field])) diff[field] = { from: before[field], to: after[field] };
  }
  return diff;
};

export const updatePersonal = async (id: string, input: EmployeePersonalInput, ctx: RecordContext): Promise<EmployeeDetail> => {
  await tenantTransaction(async (tx) => {
    await assertSectionWritable(tx, ctx, id, "employee:write");
    await writePersonal(tx, ctx, id, input);
  });
  return getEmployeeDetail(id, ctx);
};

/**
 * The personal section's write and audit, inside the caller's transaction. The caller has checked who may write (the
 * record's own update and the onboarding submission both do). Shared so the wizard writes the same rows and audit.
 */
export const writePersonal = async (tx: TenantTransactionClient, ctx: WriteContext, id: string, input: EmployeePersonalInput): Promise<void> => {
  const current = await tx.employee.findUniqueOrThrow({ where: { id }, select: PERSONAL_SELECT });
  const after = personalFromInput(input);
  const diff = diffPersonal(toPersonal(current), after);
  // The mobile number is written only when the section sent one (undefined = not part of this save).
  const phone = input.phone;
  const phoneChanged = phone !== undefined && phone !== current.phone;
  if (phone !== undefined && phoneChanged) diff.phone = { from: current.phone, to: phone };
  if (Object.keys(diff).length === 0) return;

  const duplicates = await checkContactDuplicates(
    tx,
    ctx.tenantId,
    {
      employeeId: id,
      phone: phoneChanged ? phone ?? null : null,
      emails: diff.personalEmail && after.personalEmail ? [after.personalEmail] : [],
    },
    input,
  );

  await tx.employee.update({
    where: { id },
    data: {
      ...(phoneChanged ? { phone: phone ?? null } : {}),
      dateOfBirth: after.dateOfBirth ? fromDateOnly(after.dateOfBirth) : null,
      gender: after.gender,
      personalEmail: after.personalEmail,
      maritalStatus: after.maritalStatus,
      nationality: after.nationality,
      fatherName: after.fatherName,
      currentAddress: after.currentAddress ?? Prisma.DbNull,
      permanentAddress: after.permanentAddress ?? Prisma.DbNull,
    },
  });
  await audit(
    tx,
    ctx,
    id,
    "employee.personal_update",
    { ...diff, ...(duplicates ? { duplicateOf: { from: null, to: duplicates.codes } } : {}) },
    duplicates?.reason,
  );
};

/**
 * Disability status (protected, `field:medical`), written on the employee row. Only the onboarding submission writes it
 * today; changing it on an existing record needs its own route and decision. The value never reaches the audit diff.
 */
export const writeDisabilityStatus = async (tx: TenantTransactionClient, ctx: RecordContext, id: string, value: string | null): Promise<void> => {
  await assertSectionWritable(tx, ctx, id, "field:medical:write");
  const current = await tx.employee.findUniqueOrThrow({ where: { id }, select: { disabilityStatus: true } });
  if (current.disabilityStatus === value) return;
  await tx.employee.update({ where: { id }, data: { disabilityStatus: value } });
  await audit(tx, ctx, id, "employee.disability_update", { disabilityStatus: protectedChange(current.disabilityStatus !== null) });
};

// ─── Education ──────────────────────────────────────────────────────────────────────────────────

type EducationValues = Omit<EducationItem, "id">;

const educationValues = (item: EducationValues): EducationValues => ({
  level: item.level,
  institution: item.institution,
  field: item.field,
  yearFrom: item.yearFrom,
  yearTo: item.yearTo,
  grade: item.grade,
});

/** One line per qualification, for the audit trail: "Graduate — IIT Delhi, Computer Science (2014–2018), 8.2". */
export const educationSummary = (item: EducationValues): string => {
  const years = item.yearFrom || item.yearTo ? ` (${[item.yearFrom, item.yearTo].map((year) => year ?? "?").join("–")})` : "";
  return `${EDUCATION_LEVEL_LABELS[item.level]} — ${item.institution}${item.field ? `, ${item.field}` : ""}${years}${item.grade ? `, ${item.grade}` : ""}`;
};

/** The whole list is replaced: what the form shows is what is stored, in that order. */
export const replaceEducation = async (id: string, input: EducationInput, ctx: RecordContext): Promise<EmployeeDetail> => {
  await tenantTransaction(async (tx) => {
    await assertSectionWritable(tx, ctx, id, "employee:write");
    await writeEducation(tx, ctx, id, input);
  });
  return getEmployeeDetail(id, ctx);
};

/**
 * The education list's write and audit, inside the caller's transaction. The caller has checked who may write (HR's
 * section route, or the joiner on their own joining form — spec 46).
 */
export const writeEducation = async (tx: TenantTransactionClient, ctx: WriteContext, id: string, input: EducationInput): Promise<void> => {
  {
    const current = await tx.employeeEducation.findMany({ where: { employeeId: id }, orderBy: [{ yearTo: { sort: "desc", nulls: "first" } }, { createdAt: "asc" }] });
    const before = current.map((row) => educationValues(toEducation(row)));
    const after = input.items.map(educationValues);
    if (same(before, after)) return;

    await tx.employeeEducation.deleteMany({ where: { employeeId: id } });
    if (after.length > 0) {
      await tx.employeeEducation.createMany({ data: after.map((item) => ({ ...item, tenantId: ctx.tenantId, employeeId: id })) });
    }
    await audit(tx, ctx, id, "employee.education_update", {
      education: { from: before.map(educationSummary), to: after.map(educationSummary) },
    });
  }
};

// ─── Emergency contacts and dependents ──────────────────────────────────────────────────────────

export const emergencyContactSummary = (item: Omit<EmergencyContactItem, "id">): string =>
  `${item.name} (${item.relationship})${item.phone ? ` · ${item.phone}` : ""}`;

export const replaceEmergencyContacts = async (id: string, input: EmergencyContactsInput, ctx: RecordContext): Promise<EmployeeDetail> => {
  await tenantTransaction(async (tx) => {
    await assertSectionWritable(tx, ctx, id, "employee:write");
    await writeEmergencyContacts(tx, ctx, id, input);
  });
  return getEmployeeDetail(id, ctx);
};

/** The emergency-contact list's write and audit, inside the caller's transaction (the caller has checked who may write). */
export const writeEmergencyContacts = async (tx: TenantTransactionClient, ctx: WriteContext, id: string, input: EmergencyContactsInput): Promise<void> => {
  {
    const current = await tx.dependentContact.findMany({ where: { employeeId: id, kind: "emergency" }, orderBy: { createdAt: "asc" } });
    const before = current.map((row) => ({ name: row.name, relationship: row.relationship, phone: row.phone }));
    const after = input.items.map((item) => ({ name: item.name, relationship: item.relationship, phone: item.phone }));
    if (same(before, after)) return;

    await tx.dependentContact.deleteMany({ where: { employeeId: id, kind: "emergency" } });
    if (after.length > 0) {
      await tx.dependentContact.createMany({
        data: after.map((item) => ({ ...item, tenantId: ctx.tenantId, employeeId: id, kind: "emergency" as const })),
      });
    }
    await audit(tx, ctx, id, "employee.emergency_contacts_update", {
      emergencyContacts: { from: before.map(emergencyContactSummary), to: after.map(emergencyContactSummary) },
    });
  }
};

const DEPENDENTS_ROUTE = "PUT /api/core-hr/employees/:id/dependents";

/** Medical-protected (`field:medical`): the audit diff names the section but writes "[protected]" for its contents. */
export const replaceDependents = async (id: string, input: DependentsInput, ctx: RecordContext): Promise<EmployeeDetail> => {
  await requireFieldWrite(ctx, "medical", DEPENDENTS_ROUTE);
  await tenantTransaction(async (tx) => {
    await assertSectionWritable(tx, ctx, id, "field:medical:write");
    await writeDependents(tx, ctx, id, input);
  });
  return getEmployeeDetail(id, ctx);
};

/**
 * The dependents list's write and audit (medical-protected: the diff names the section, never its contents), inside the
 * caller's transaction. The caller has checked who may write: HR with `field:medical:write`, or the joiner entering
 * their own dependents on the joining form (spec 46).
 */
export const writeDependents = async (tx: TenantTransactionClient, ctx: WriteContext, id: string, input: DependentsInput): Promise<void> => {
  {
    const current = await tx.dependentContact.findMany({ where: { employeeId: id, kind: "dependent" }, orderBy: { createdAt: "asc" } });
    const before = current.map((row) => {
      const { id: _id, ...values } = toDependent(row);
      return values;
    });
    const after = input.items.map((item) => ({
      name: item.name,
      relationship: item.relationship,
      phone: item.phone,
      dateOfBirth: item.dateOfBirth,
      isMedicalRelevant: item.isMedicalRelevant,
    }));
    if (same(before, after)) return;

    await tx.dependentContact.deleteMany({ where: { employeeId: id, kind: "dependent" } });
    if (after.length > 0) {
      await tx.dependentContact.createMany({
        data: after.map((item) => ({
          ...item,
          dateOfBirth: item.dateOfBirth ? fromDateOnly(item.dateOfBirth) : null,
          tenantId: ctx.tenantId,
          employeeId: id,
          kind: "dependent" as const,
        })),
      });
    }
    await audit(tx, ctx, id, "employee.dependents_update", {
      dependents: protectedChange(before.length > 0),
      dependentCount: { from: before.length, to: after.length },
    });
  }
};

// ─── Bank accounts ──────────────────────────────────────────────────────────────────────────────

const BANK_CREATE_ROUTE = "POST /api/core-hr/employees/:id/bank-accounts";
const BANK_UPDATE_ROUTE = "PATCH /api/core-hr/employees/:id/bank-accounts/:accountId";

const concurrentChange = (): AppError =>
  new AppError(409, "CONFLICT", "This record was changed at the same time by someone else. Reload it and try again.");

/**
 * The write behind a new primary bank account, inside the caller's transaction: the current primary is kept as
 * `replaced` (never deleted) and the new one becomes the active primary, with an audit row. The caller has already
 * checked who may write. Shared by HR's own edit (createBankAccount) and an approved self-service change (spec 40).
 */
export const writeNewPrimaryBankAccount = async (tx: TenantTransactionClient, ctx: WriteContext, id: string, input: BankAccountCreateInput): Promise<void> => {
  const previous = await tx.bankAccount.findFirst({ where: { employeeId: id, isPrimary: true, status: "active" } });
  if (previous) {
    await tx.bankAccount.update({ where: { id: previous.id }, data: { isPrimary: false, status: "replaced" } });
  }

  const created = await tx.bankAccount.create({
    data: {
      tenantId: ctx.tenantId,
      employeeId: id,
      accountNumber: seal(ctx.tenantId, { table: "BankAccount", column: "accountNumber" }, input.accountNumber),
      accountLast4: lastFour(input.accountNumber),
      ifsc: seal(ctx.tenantId, { table: "BankAccount", column: "ifsc" }, input.ifsc),
      bankName: input.bankName,
      holderName: input.holderName,
      isPrimary: true,
      status: "active",
      effectiveFrom: fromDateOnly(input.effectiveFrom),
      bankBranch: input.bankBranch ?? null,
      bankBranchAddress: input.bankBranchAddress ?? null,
      accountType: input.accountType ?? null,
    },
  });

  await audit(tx, ctx, id, "bank_account.create", {
    accountNumber: protectedChange(previous !== null),
    ifsc: protectedChange(previous !== null),
    accountLast4: { from: previous?.accountLast4 ?? null, to: created.accountLast4 },
    bankName: { from: previous?.bankName ?? null, to: created.bankName },
    holderName: { from: previous?.holderName ?? null, to: created.holderName },
    effectiveFrom: { from: previous ? toDateOnly(previous.effectiveFrom) : null, to: input.effectiveFrom },
    bankBranch: { from: previous?.bankBranch ?? null, to: created.bankBranch },
    bankBranchAddress: { from: previous?.bankBranchAddress ?? null, to: created.bankBranchAddress },
    accountType: { from: previous?.accountType ?? null, to: created.accountType },
  });
};

/**
 * A bank account entered by the employee themselves (spec 46 joining form): kept `pending` and not primary, so nothing
 * unverified reaches payroll, until HR with `field:bank:write` verifies it. A second save before verification corrects
 * the same pending row. Encrypted like every account; the audit diff carries only the last four digits.
 */
export const writePendingBankAccount = async (
  tx: TenantTransactionClient,
  ctx: WriteContext,
  id: string,
  input: BankAccountCreateInput,
  pendingId: string | null,
): Promise<string> => {
  const existing = pendingId ? await tx.bankAccount.findFirst({ where: { id: pendingId, employeeId: id, status: "pending" } }) : null;
  const data = {
    accountNumber: seal(ctx.tenantId, { table: "BankAccount", column: "accountNumber" }, input.accountNumber),
    accountLast4: lastFour(input.accountNumber),
    ifsc: seal(ctx.tenantId, { table: "BankAccount", column: "ifsc" }, input.ifsc),
    bankName: input.bankName,
    holderName: input.holderName,
    effectiveFrom: fromDateOnly(input.effectiveFrom),
    bankBranch: input.bankBranch ?? null,
    bankBranchAddress: input.bankBranchAddress ?? null,
    accountType: input.accountType ?? null,
  };
  const saved = existing
    ? await tx.bankAccount.update({ where: { id: existing.id }, data })
    : await tx.bankAccount.create({ data: { ...data, tenantId: ctx.tenantId, employeeId: id, isPrimary: false, status: "pending" } });
  await audit(tx, ctx, id, existing ? "bank_account.pending_update" : "bank_account.pending_create", {
    accountNumber: protectedChange(existing !== null),
    ifsc: protectedChange(existing !== null),
    accountLast4: { from: existing?.accountLast4 ?? null, to: saved.accountLast4 },
    bankName: { from: existing?.bankName ?? null, to: saved.bankName },
    status: { from: existing ? "pending" : null, to: "pending" },
  });
  return saved.id;
};

/** The personal section as an input, for a caller that changes only part of it (the joining form's sub-sections). */
export const currentPersonalInput = async (tx: TenantTransactionClient, id: string): Promise<EmployeePersonalInput> => {
  const personal = toPersonal(await tx.employee.findUniqueOrThrow({ where: { id }, select: PERSONAL_SELECT }));
  return { ...personal, acknowledgeDuplicate: false, duplicateReason: null };
};

/** A new primary account. The previous primary is kept as `replaced`, never deleted. */
export const createBankAccount = async (id: string, input: BankAccountCreateInput, ctx: RecordContext): Promise<EmployeeDetail> => {
  await requireFieldWrite(ctx, "bank", BANK_CREATE_ROUTE);
  try {
    await tenantTransaction(async (tx) => {
      await assertSectionWritable(tx, ctx, id, "field:bank:write");
      await writeNewPrimaryBankAccount(tx, ctx, id, input);
    });
  } catch (err) {
    // Two new accounts saved at once: the one-primary index lets only one of them be the primary.
    if (isUniqueViolation(err)) throw concurrentChange();
    throw err;
  }
  return getEmployeeDetail(id, ctx);
};

/** A correction to an active account. A blank number or IFSC keeps the stored one. */
export const updateBankAccount = async (
  id: string,
  accountId: string,
  input: BankAccountUpdateInput,
  ctx: RecordContext,
): Promise<EmployeeDetail> => {
  await requireFieldWrite(ctx, "bank", BANK_UPDATE_ROUTE);
  await tenantTransaction(async (tx) => {
    await assertSectionWritable(tx, ctx, id, "field:bank:write");
    const account = await tx.bankAccount.findFirst({ where: { id: accountId, employeeId: id } });
    if (!account) throw new AppError(404, "NOT_FOUND", "Bank account not found");
    if (account.status !== "active") throw new AppError(409, "CONFLICT", "Only an active account can be corrected. Add a new account instead.");

    const numberChanged =
      input.accountNumber !== null && input.accountNumber !== unseal(ctx.tenantId, { table: "BankAccount", column: "accountNumber" }, account.accountNumber);
    const ifscChanged = input.ifsc !== null && input.ifsc !== unseal(ctx.tenantId, { table: "BankAccount", column: "ifsc" }, account.ifsc);

    const diff: AuditDiff = {};
    if (numberChanged) {
      diff.accountNumber = protectedChange(true);
      diff.accountLast4 = { from: account.accountLast4, to: lastFour(input.accountNumber!) };
    }
    if (ifscChanged) diff.ifsc = protectedChange(true);
    if (input.bankName !== account.bankName) diff.bankName = { from: account.bankName, to: input.bankName };
    if (input.holderName !== account.holderName) diff.holderName = { from: account.holderName, to: input.holderName };
    if (input.effectiveFrom !== toDateOnly(account.effectiveFrom)) {
      diff.effectiveFrom = { from: toDateOnly(account.effectiveFrom), to: input.effectiveFrom };
    }
    if (Object.keys(diff).length === 0) return;

    await tx.bankAccount.update({
      where: { id: accountId },
      data: {
        ...(numberChanged
          ? {
              accountNumber: seal(ctx.tenantId, { table: "BankAccount", column: "accountNumber" }, input.accountNumber!),
              accountLast4: lastFour(input.accountNumber!),
            }
          : {}),
        ...(ifscChanged ? { ifsc: seal(ctx.tenantId, { table: "BankAccount", column: "ifsc" }, input.ifsc!) } : {}),
        bankName: input.bankName,
        holderName: input.holderName,
        effectiveFrom: fromDateOnly(input.effectiveFrom),
      },
    });
    await audit(tx, ctx, id, "bank_account.update", { ...diff, accountId: { from: null, to: accountId } });
  });
  return getEmployeeDetail(id, ctx);
};

// ─── Statutory identifiers ──────────────────────────────────────────────────────────────────────

const STATUTORY_ROUTE = "PUT /api/core-hr/employees/:id/statutory-ids/:type";

export const requireStatutoryImportWrite = (ctx: RecordContext): Promise<void> =>
  requireFieldWrite(ctx, "statutory_id", STATUTORY_ROUTE);

/** The hard stop of EMP-006: names the other record by code and masked name, never by its number. */
const identityClash = (type: StatutoryIdType, other: { code: string; name: string }): AppError =>
  new AppError(
    409,
    "CONFLICT",
    `This ${STATUTORY_ID_LABELS[type]} matches ${other.code}, ${maskPersonName(other.name)} — open that record or correct the number.`,
    "idNumber",
  );

const findIdentityHolder = (
  client: Pick<TenantTransactionClient, "statutoryIdentifier">,
  type: StatutoryIdType,
  valueHash: string,
  excludeEmployeeId: string,
) =>
  client.statutoryIdentifier.findFirst({
    where: { type, valueHash, NOT: { employeeId: excludeEmployeeId } },
    select: { employee: { select: { code: true, name: true } } },
  });

/**
 * The write behind one statutory identifier, inside the caller's transaction: refuses a number another employee of the
 * tenant holds (EMP-006), then creates or corrects the row and audits it. The caller has checked who may write and the
 * number's format. Shared by HR's own edit (saveStatutoryId) and an approved self-service change (spec 40). The same number on another
 * employee is also refused by the unique (tenant, type, hash) index when two saves race; another tenant may hold it.
 */
export const writeStatutoryId = async (tx: TenantTransactionClient, ctx: WriteContext, id: string, type: StatutoryIdType, input: StatutoryIdInput): Promise<void> => {
  const expiresOn = type === "passport" ? input.expiresOn : null;
  const valueHash = hashField(input.idNumber);
  const existing = await tx.statutoryIdentifier.findFirst({ where: { employeeId: id, type } });
  if (existing && existing.valueHash === valueHash && optionalDate(existing.expiresOn) === expiresOn) return;

  const holder = await findIdentityHolder(tx, type, valueHash, id);
  if (holder) throw identityClash(type, holder.employee);

  const data = {
    value: seal(ctx.tenantId, { table: "StatutoryIdentifier", column: "value" }, input.idNumber),
    valueHash,
    last4: lastFour(input.idNumber),
    expiresOn: expiresOn ? fromDateOnly(expiresOn) : null,
  };
  if (existing) {
    await tx.statutoryIdentifier.update({ where: { id: existing.id }, data });
  } else {
    await tx.statutoryIdentifier.create({ data: { ...data, tenantId: ctx.tenantId, employeeId: id, type } });
  }

  const diff: AuditDiff = { identifier: { from: existing ? STATUTORY_ID_LABELS[type] : null, to: STATUTORY_ID_LABELS[type] } };
  if (!existing || existing.valueHash !== valueHash) {
    diff.idNumber = protectedChange(existing !== null);
    diff.last4 = { from: existing?.last4 ?? null, to: data.last4 };
  }
  if (optionalDate(existing?.expiresOn ?? null) !== expiresOn) {
    diff.expiresOn = { from: optionalDate(existing?.expiresOn ?? null), to: expiresOn };
  }
  await audit(tx, ctx, id, existing ? "statutory_id.update" : "statutory_id.create", diff);
};

export const saveStatutoryId = async (
  id: string,
  type: StatutoryIdType,
  input: StatutoryIdInput,
  ctx: RecordContext,
): Promise<EmployeeDetail> => {
  const formatError = statutoryIdError(type, input.idNumber);
  if (formatError) throw new AppError(400, "VALIDATION_ERROR", formatError, "idNumber");
  const valueHash = hashField(input.idNumber);

  await requireFieldWrite(ctx, "statutory_id", STATUTORY_ROUTE);
  try {
    await tenantTransaction(async (tx) => {
      await assertSectionWritable(tx, ctx, id, "field:statutory_id:write");
      await writeStatutoryId(tx, ctx, id, type, input);
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // Lost a race to another save of the same number (or of this employee's same type). The aborted transaction cannot
    // be asked, so look the holder up afresh.
    const holder = await findIdentityHolder(tenantPrisma, type, valueHash, id);
    throw holder ? identityClash(type, holder.employee) : concurrentChange();
  }
  return getEmployeeDetail(id, ctx);
};

/** Reuse the protected write and audit path inside an import's employee transaction. */
export const saveStatutoryIdInTransaction = async (
  tx: TenantTransactionClient,
  id: string,
  type: StatutoryIdType,
  input: StatutoryIdInput,
  ctx: RecordContext,
): Promise<void> => {
  const formatError = statutoryIdError(type, input.idNumber);
  if (formatError) throw new AppError(400, "VALIDATION_ERROR", formatError, "idNumber");
  await assertSectionWritable(tx, ctx, id, "field:statutory_id:write");
  await writeStatutoryId(tx, ctx, id, type, input);
};

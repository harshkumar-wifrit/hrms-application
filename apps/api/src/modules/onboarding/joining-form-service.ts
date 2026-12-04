// The joiner's own joining form (spec 46, ONB-001), at `/api/ess/joining`. Open to the joiner before day one (the
// pre-joining gate allows these routes) and until `joiningFormDays` after the joining date; afterwards changes go
// through self-service requests (spec 40).
//
// Every section is written by the same writer HR's section route uses (spec 34), so encryption, masking on read,
// statutory uniqueness (EMP-006), duplicate checks and audit rows are the ones already in force. The joiner writes their
// OWN record only: the employee id is the session's, never a parameter. No field permission is granted to anyone by
// this: the joiner enters their own data the way spec 40 lets them request a change to it, and the bank account they
// enter stays `pending` until HR with `field:bank:write` verifies it.
//
// What the form may replace (decision 46-5): identity numbers and dependents are written to the record when saved, so
// the form may only ADD them, or change values the joiner entered on it themselves. A number or a dependents list that
// anyone else recorded — HR, the Add Employee wizard, an import, an approved request, or a row with no audit trail — is
// shown as "recorded by HR" and refused here: a draft never replaces information HR holds, and nothing is lost. HR
// corrects such values on the record (with the field permission). Who wrote a value last is read from the audit row
// every writer leaves in the same transaction.
import {
  JOINING_SECTION_SCHEMAS,
  STATUTORY_ID_LABELS,
  isJoiningSectionKey,
  statutoryIdError,
  type JoiningOwnValues,
  type JoiningSectionKey,
  type MyJoiningResponse,
  type StatutoryIdType,
} from "@hrms/shared";
import type { z } from "zod";
import { Prisma } from "../../generated/prisma/client.js";
import type { Access } from "../../lib/access/rbac.js";
import { writeAudit } from "../../lib/audit.js";
import { isoDateOf, todayInTimeZone } from "../../lib/dates.js";
import { AppError } from "../../lib/errors.js";
import { joiningDateOf } from "../../lib/onboarding/joining-access.js";
import { tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { checkContactDuplicates } from "../core-hr/employee-duplicates.js";
import {
  currentPersonalInput,
  toPersonal,
  writeDependents,
  writeEducation,
  writeEmergencyContacts,
  writePendingBankAccount,
  writePersonal,
  writeStatutoryId,
} from "../core-hr/employee-record-service.js";
import { confirmUpload, requestUpload } from "../documents/document-service.js";
import { documentTypeIdOf, formClosesOn, itemsWithData, joiningCatalogue, JOINING_FORM_TASK_SOURCE, toItemViews } from "./joining-items.js";

type Tx = TenantTransactionClient;
export type JoinerContext = { tenantId: string; userId: string; access: Access };

const noForm = (): AppError => new AppError(404, "NOT_FOUND", "You have no joining form.");
const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

const ownEmployeeId = (ctx: JoinerContext): string => {
  if (!ctx.access.employeeId) throw noForm();
  return ctx.access.employeeId;
};

type FormState = {
  employeeId: string;
  joining: { id: string; status: "pending" | "confirmed" | "cancelled" };
  joiningDate: string;
  closesOn: string;
  open: boolean;
};

const loadForm = async (tx: Tx, ctx: JoinerContext): Promise<FormState> => {
  const employeeId = ownEmployeeId(ctx);
  const joining = await tx.employeeJoining.findUnique({ where: { employeeId }, select: { id: true, status: true } });
  if (!joining || joining.status === "cancelled") throw noForm();
  const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenantId }, select: { timezone: true, joiningFormDays: true } });
  const employee = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { joinedAt: true } });
  const joiningDate = (await joiningDateOf(tx, employeeId)) ?? isoDateOf(employee.joinedAt);
  const closesOn = formClosesOn(joiningDate, tenant.joiningFormDays);
  return { employeeId, joining, joiningDate, closesOn, open: todayInTimeZone(tenant.timezone) <= closesOn };
};

const assertOpen = (form: FormState): void => {
  if (!form.open) {
    throw new AppError(409, "CONFLICT", "Your joining form is closed. Request changes to your record through Requests instead.");
  }
};

const itemRow = (tx: Tx, joiningId: string, itemKey: string) => tx.joiningFormItem.findUnique({ where: { joiningId_itemKey: { joiningId, itemKey } } });

// ─── Provenance: what HR recorded ────────────────────────────────────────────────────────────────

const STATUTORY_ACTIONS = ["statutory_id.create", "statutory_id.update"];
const DEPENDENTS_ACTIONS = ["employee.dependents_update"];

/** Whether `userId` is the last writer of this part of the record (the newest audit row for it). No row → not them. */
const lastWrittenBy = async (tx: Tx, employeeId: string, userId: string, actions: readonly string[], identifierLabel?: string): Promise<boolean> => {
  const row = await tx.auditLog.findFirst({
    where: {
      recordType: "Employee",
      recordId: employeeId,
      action: { in: [...actions] },
      ...(identifierLabel ? { diff: { path: ["identifier", "to"], equals: identifierLabel } } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { actorUserId: true },
  });
  return row?.actorUserId === userId;
};

export type HrRecorded = { statutory: ReadonlySet<StatutoryIdType>; dependents: boolean };

/** The identity numbers and dependents on the joiner's record that someone other than the joiner recorded. */
export const hrRecordedParts = async (tx: Tx, employeeId: string, joinerUserId: string): Promise<HrRecorded> => {
  const ids = await tx.statutoryIdentifier.findMany({ where: { employeeId }, select: { type: true } });
  const statutory = new Set<StatutoryIdType>();
  for (const { type } of ids) {
    const kind = type as StatutoryIdType;
    if (!(await lastWrittenBy(tx, employeeId, joinerUserId, STATUTORY_ACTIONS, STATUTORY_ID_LABELS[kind]))) statutory.add(kind);
  }
  const dependentCount = await tx.dependentContact.count({ where: { employeeId, kind: "dependent" } });
  const dependents = dependentCount > 0 && !(await lastWrittenBy(tx, employeeId, joinerUserId, DEPENDENTS_ACTIONS));
  return { statutory, dependents };
};

const recordedByHrError = (what: string, field?: string): AppError =>
  new AppError(409, "CONFLICT", `HR has already recorded your ${what}. It cannot be changed from the joining form — tell HR if it is wrong.`, field);

const assertEditable = (status: string | undefined): void => {
  if (status === "submitted") throw new AppError(409, "CONFLICT", "This part is with HR for verification. You can change it if HR returns it.");
  if (status === "verified") throw new AppError(409, "CONFLICT", "This part is verified. Request changes through Requests instead.");
};

// ─── Read ────────────────────────────────────────────────────────────────────────────────────────

const ownValues = async (tx: Tx, employeeId: string, pendingBankId: string | null, joinerUserId: string): Promise<JoiningOwnValues> => {
  const personal = (await currentPersonalInput(tx, employeeId)) as ReturnType<typeof toPersonal>;
  const employee = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { phone: true } });
  const education = await tx.employeeEducation.findMany({ where: { employeeId }, orderBy: [{ yearTo: { sort: "desc", nulls: "first" } }, { createdAt: "asc" }] });
  const contacts = await tx.dependentContact.findMany({ where: { employeeId }, orderBy: { createdAt: "asc" } });
  const bank = pendingBankId
    ? await tx.bankAccount.findFirst({ where: { id: pendingBankId, employeeId, status: { in: ["pending", "active"] } } })
    : await tx.bankAccount.findFirst({ where: { employeeId, isPrimary: true, status: "active" } });
  const ids = await tx.statutoryIdentifier.findMany({ where: { employeeId }, select: { type: true, last4: true, expiresOn: true }, orderBy: { type: "asc" } });
  const hr = await hrRecordedParts(tx, employeeId, joinerUserId);
  return {
    personal: {
      dateOfBirth: personal.dateOfBirth,
      gender: personal.gender,
      maritalStatus: personal.maritalStatus,
      nationality: personal.nationality,
      fatherName: personal.fatherName,
    },
    contact: { phone: employee.phone, personalEmail: personal.personalEmail },
    addresses: { currentAddress: personal.currentAddress, permanentAddress: personal.permanentAddress },
    education: education.map((row) => ({ level: row.level as JoiningOwnValues["education"][number]["level"], institution: row.institution, field: row.field, yearFrom: row.yearFrom, yearTo: row.yearTo, grade: row.grade })),
    emergencyContacts: contacts.filter((row) => row.kind === "emergency").map((row) => ({ name: row.name, relationship: row.relationship, phone: row.phone ?? "" })),
    dependents: contacts
      .filter((row) => row.kind === "dependent")
      .map((row) => ({
        name: row.name,
        relationship: row.relationship,
        phone: row.phone,
        dateOfBirth: row.dateOfBirth ? isoDateOf(row.dateOfBirth) : null,
        isMedicalRelevant: row.isMedicalRelevant,
      })),
    dependentsRecordedByHr: hr.dependents,
    bank: bank
      ? { bankName: bank.bankName, holderName: bank.holderName, accountLast4: bank.accountLast4, status: bank.status === "pending" ? "pending" : "active", effectiveFrom: isoDateOf(bank.effectiveFrom) }
      : null,
    statutory: ids.map((row) => ({
      type: row.type as StatutoryIdType,
      last4: row.last4,
      expiresOn: row.expiresOn ? isoDateOf(row.expiresOn) : null,
      recordedByHr: hr.statutory.has(row.type as StatutoryIdType),
    })),
  };
};

export const getMyJoining = async (ctx: JoinerContext): Promise<MyJoiningResponse> =>
  tenantTransaction(async (tx) => {
    const form = await loadForm(tx, ctx);
    const employee = await tx.employee.findUniqueOrThrow({ where: { id: form.employeeId }, select: { id: true, name: true, code: true } });
    const rows = await tx.joiningFormItem.findMany({ where: { joiningId: form.joining.id } });
    const pendingBank = rows.find((row) => row.itemKey === "bank")?.pendingBankAccountId ?? null;
    const catalogue = await joiningCatalogue(tx);
    const types = await tx.documentType.findMany({
      where: { id: { in: catalogue.flatMap((item) => (item.documentTypeId ? [item.documentTypeId] : [])) } },
      select: { id: true, name: true, requiresExpiry: true },
    });
    return {
      employee,
      joiningDate: form.joiningDate,
      status: form.joining.status,
      formClosesOn: form.closesOn,
      formOpen: form.open,
      items: toItemViews(catalogue, rows, await itemsWithData(tx, form.employeeId, pendingBank)),
      values: await ownValues(tx, form.employeeId, pendingBank, ctx.userId),
      documentTypes: types,
    };
  });

// ─── Save a section ──────────────────────────────────────────────────────────────────────────────

const writeSection = async (tx: Tx, ctx: JoinerContext, employeeId: string, key: JoiningSectionKey, raw: unknown, pendingBankId: string | null): Promise<string | null> => {
  const writer = { tenantId: ctx.tenantId, actorUserId: ctx.userId };
  const parse = <S extends z.ZodType>(schema: S): z.output<S> => {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new AppError(400, "VALIDATION_ERROR", issue?.message ?? "Check this section", issue?.path.join(".") || undefined);
    }
    return parsed.data;
  };

  switch (key) {
    case "personal":
      await writePersonal(tx, writer, employeeId, { ...(await currentPersonalInput(tx, employeeId)), ...parse(JOINING_SECTION_SCHEMAS.personal) });
      return pendingBankId;
    case "addresses":
      await writePersonal(tx, writer, employeeId, { ...(await currentPersonalInput(tx, employeeId)), ...parse(JOINING_SECTION_SCHEMAS.addresses) });
      return pendingBankId;
    case "contact": {
      const input = parse(JOINING_SECTION_SCHEMAS.contact);
      await writePersonal(tx, writer, employeeId, {
        ...(await currentPersonalInput(tx, employeeId)),
        personalEmail: input.personalEmail,
        acknowledgeDuplicate: input.acknowledgeDuplicate,
        duplicateReason: input.duplicateReason,
      });
      const employee = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { phone: true } });
      if (employee.phone !== input.phone) {
        const duplicate = input.phone
          ? await checkContactDuplicates(tx, ctx.tenantId, { employeeId, phone: input.phone, emails: [] }, { acknowledgeDuplicate: input.acknowledgeDuplicate, duplicateReason: input.duplicateReason })
          : null;
        await tx.employee.update({ where: { id: employeeId }, data: { phone: input.phone } });
        await writeAudit(tx, {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: "employee.phone_self_update",
          recordType: "Employee",
          recordId: employeeId,
          diff: { phone: { from: employee.phone, to: input.phone }, source: { from: null, to: "joining form" } },
          reason: duplicate?.reason,
        });
      }
      return pendingBankId;
    }
    case "education":
      await writeEducation(tx, writer, employeeId, parse(JOINING_SECTION_SCHEMAS.education));
      return pendingBankId;
    case "emergency_contacts":
      await writeEmergencyContacts(tx, writer, employeeId, parse(JOINING_SECTION_SCHEMAS.emergency_contacts));
      return pendingBankId;
    case "dependents": {
      const input = parse(JOINING_SECTION_SCHEMAS.dependents);
      if ((await hrRecordedParts(tx, employeeId, ctx.userId)).dependents) throw recordedByHrError("dependents");
      await writeDependents(tx, writer, employeeId, input);
      return pendingBankId;
    }
    case "bank":
      return writePendingBankAccount(tx, writer, employeeId, parse(JOINING_SECTION_SCHEMAS.bank), pendingBankId);
    case "statutory": {
      const items = parse(JOINING_SECTION_SCHEMAS.statutory).items;
      const hr = await hrRecordedParts(tx, employeeId, ctx.userId);
      for (const item of items) {
        const formatError = statutoryIdError(item.type, item.idNumber);
        if (formatError) throw new AppError(400, "VALIDATION_ERROR", formatError, "idNumber");
        if (hr.statutory.has(item.type)) throw recordedByHrError(STATUTORY_ID_LABELS[item.type], "idNumber");
      }
      for (const item of items) {
        await writeStatutoryId(tx, writer, employeeId, item.type, { idNumber: item.idNumber, expiresOn: item.expiresOn });
      }
      return pendingBankId;
    }
  }
};

/** Saves one section of the joiner's own record (a draft: it is not with HR until submitted). */
export const saveSection = async (key: string, raw: unknown, ctx: JoinerContext): Promise<MyJoiningResponse> => {
  if (!isJoiningSectionKey(key)) throw new AppError(404, "NOT_FOUND", "Unknown joining form section");
  try {
    await tenantTransaction(async (tx) => {
      const form = await loadForm(tx, ctx);
      assertOpen(form);
      const existing = await itemRow(tx, form.joining.id, key);
      assertEditable(existing?.status);
      const pendingBankId = await writeSection(tx, ctx, form.employeeId, key, raw, existing?.pendingBankAccountId ?? null);
      if (existing) {
        if (pendingBankId !== existing.pendingBankAccountId) await tx.joiningFormItem.update({ where: { id: existing.id }, data: { pendingBankAccountId: pendingBankId } });
      } else {
        await tx.joiningFormItem.create({
          data: { tenantId: ctx.tenantId, joiningId: form.joining.id, employeeId: form.employeeId, itemKey: key, pendingBankAccountId: pendingBankId },
        });
      }
    });
  } catch (err) {
    // Two saves of the same identity number raced; the unique index refused the second.
    if (isUniqueViolation(err)) throw new AppError(409, "CONFLICT", "This number is already on another record, or was saved at the same time. Reload and try again.", "idNumber");
    throw err;
  }
  return getMyJoining(ctx);
};

// ─── Submit an item ──────────────────────────────────────────────────────────────────────────────

/** Sends one item to HR for verification. Its task (owned by the joiner) is done until HR returns it. */
export const submitItem = async (itemKey: string, ctx: JoinerContext): Promise<MyJoiningResponse> => {
  await tenantTransaction(async (tx) => {
    const form = await loadForm(tx, ctx);
    assertOpen(form);
    const catalogue = await joiningCatalogue(tx);
    if (!catalogue.some((item) => item.key === itemKey)) throw new AppError(404, "NOT_FOUND", "Unknown joining form item");
    const existing = await itemRow(tx, form.joining.id, itemKey);
    assertEditable(existing?.status);
    const present = await itemsWithData(tx, form.employeeId, existing?.pendingBankAccountId ?? null);
    if (!present.has(itemKey)) throw new AppError(400, "VALIDATION_ERROR", "Fill this in (or upload the document) before sending it for verification.");

    const now = new Date();
    const from = existing?.status ?? "not_started";
    if (existing) {
      await tx.joiningFormItem.update({ where: { id: existing.id }, data: { status: "submitted", submittedAt: now, returnReason: null } });
    } else {
      await tx.joiningFormItem.create({
        data: { tenantId: ctx.tenantId, joiningId: form.joining.id, employeeId: form.employeeId, itemKey, status: "submitted", submittedAt: now },
      });
    }
    await tx.task.updateMany({
      where: { sourceType: JOINING_FORM_TASK_SOURCE, sourceId: form.joining.id, itemKey, status: "open" },
      data: { status: "done", completedAt: now, completedBy: ctx.userId, note: "Submitted for verification" },
    });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "joining.item_submit",
      recordType: "Employee",
      recordId: form.employeeId,
      diff: { item: { from: null, to: itemKey }, status: { from, to: "submitted" } },
    });
  });
  return getMyJoining(ctx);
};

// ─── Mandatory documents ─────────────────────────────────────────────────────────────────────────

/** An upload link for one of the joiner's mandatory documents — spec 36's own upload, for the joiner's own record only. */
export const requestJoiningUpload = async (
  input: { typeId: string; filename: string; contentType: string; sizeBytes: number; expiresOn: string | null },
  ctx: JoinerContext,
) => {
  const employeeId = ownEmployeeId(ctx);
  await tenantTransaction(async (tx) => {
    const form = await loadForm(tx, ctx);
    assertOpen(form);
    const catalogue = await joiningCatalogue(tx);
    const item = catalogue.find((entry) => documentTypeIdOf(entry.key) === input.typeId);
    if (!item) throw new AppError(400, "VALIDATION_ERROR", "That is not one of your joining documents", "typeId");
    assertEditable((await itemRow(tx, form.joining.id, item.key))?.status);
  });
  return requestUpload({ ...input, employeeId }, { tenantId: ctx.tenantId, actorUserId: ctx.userId, access: ctx.access });
};

/** Confirms the joiner's own upload (spec 36 checks the document is theirs). */
export const confirmJoiningUpload = async (documentId: string, ctx: JoinerContext) => {
  const employeeId = ownEmployeeId(ctx);
  const document = await tenantTransaction((tx) => tx.document.findUnique({ where: { id: documentId }, select: { employeeId: true } }));
  if (!document || document.employeeId !== employeeId) throw new AppError(404, "NOT_FOUND", "Document not found");
  return confirmUpload(documentId, { tenantId: ctx.tenantId, actorUserId: ctx.userId, access: ctx.access });
};

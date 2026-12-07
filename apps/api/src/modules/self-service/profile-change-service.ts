// Spec 40 — self-service profile changes (EMP-004, UF-H). An employee asks for a change to their own bank account, legal
// name, government ID or address; it goes through the approval engine as a `profile_change` request and the record is
// untouched until the last approver approves. The outcome handlers registered here apply the change inside the
// transaction that records that approval, so the decision and the change commit together or not at all.
//
// What is held while a request is open (decision 40-2): the proposed values in `ProfileChange.proposed` — bank and ID
// numbers sealed with the field key, exactly like their home columns — and a masked "what changes" summary. Anyone who
// may see the request sees only the summary: last four digits, never a full number. The sealed values are erased when
// the request closes, whatever the outcome; by then they are either in the record or not needed.
//
// The engine's payload carries only `kind` (and the ID type) — never a protected value (spec 37).
import {
  PROFILE_CHANGE_LABELS,
  PROFILE_CHANGE_TYPE,
  STATUTORY_ID_LABELS,
  statutoryIdError,
  type EmployeeAddress,
  type ProfileChangeInput,
  type ProfileChangeItem,
  type ProfileChangeKind,
  type ProfileChangeLine,
  type ProfileChangeListResponse,
  type ProfileChangeStatus,
  type StatutoryIdType,
  type SelfServicePhoneInput,
} from "@hrms/shared";
import { Prisma } from "../../generated/prisma/client.js";
import { canSeeRequest, resubmitApproval, submitApproval } from "../../lib/approvals/engine.js";
import { isApprovalSourceRegistered, registerApprovalOutcome, type ApprovalOutcomeContext } from "../../lib/approvals/registry.js";
import type { Access } from "../../lib/access/rbac.js";
import { writeAudit, type AuditDiff } from "../../lib/audit.js";
import { AppError } from "../../lib/errors.js";
import { decryptField, encryptField, type EncryptedField } from "../../lib/field-protection/field-encryption.js";
import { fieldKeyProvider } from "../../lib/field-protection/field-encryption-provider.js";
import { tenantPrisma, tenantTransaction, type TenantTransactionClient } from "../../lib/tenant-scope.js";
import { writeStatutoryId } from "../core-hr/employee-record-service.js";
import { checkContactDuplicates } from "../core-hr/employee-duplicates.js";
import { canReachEmployee } from "../../lib/access/scope.js";

export type SelfServiceContext = { tenantId: string; userId: string; access: Access };

const notFound = (): AppError => new AppError(404, "NOT_FOUND", "Request not found");

// ─── Sealing the proposed values ────────────────────────────────────────────────────────────────

type SealedColumn = "proposed.accountNumber" | "proposed.ifsc" | "proposed.idNumber";

const seal = (tenantId: string, column: SealedColumn, plaintext: string): EncryptedField =>
  encryptField(plaintext, { table: "ProfileChange", column, tenantId }, fieldKeyProvider);

const sealBank = (tenantId: string, column: "accountNumber" | "ifsc", plaintext: string): EncryptedField =>
  encryptField(plaintext, { table: "BankAccount", column, tenantId }, fieldKeyProvider);

const unseal = (tenantId: string, column: SealedColumn, stored: unknown): string =>
  decryptField(stored as EncryptedField, { table: "ProfileChange", column, tenantId }, fieldKeyProvider);

/** What `proposed` holds for each kind. Sealed fields are `EncryptedField`s; the rest are plain. */
type ProposedBank = { pendingBankAccountId: string };
type ProposedName = { name: string };
type ProposedStatutory = { idNumber: EncryptedField; expiresOn: string | null };
type ProposedAddress = { currentAddress: EmployeeAddress | null; permanentAddress: EmployeeAddress | null };

// ─── The masked summary ─────────────────────────────────────────────────────────────────────────

const masked = (last4: string | null | undefined): string | null => (last4 ? `•••• ${last4}` : null);

export const formatAddress = (address: EmployeeAddress | null): string | null =>
  address ? [address.line1, address.line2, address.city, address.state, address.postalCode, address.country].filter(Boolean).join(", ") : null;

const parseAddress = (value: Prisma.JsonValue | null): EmployeeAddress | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as unknown as EmployeeAddress) : null);

/** Same key order every time, so a stored address and a proposed one compare equal exactly when every part does. */
const canonicalAddress = (address: EmployeeAddress | null): EmployeeAddress | null =>
  address
    ? { line1: address.line1, line2: address.line2 ?? null, city: address.city, state: address.state, postalCode: address.postalCode, country: address.country }
    : null;

const sameAddress = (a: EmployeeAddress | null, b: EmployeeAddress | null): boolean => JSON.stringify(canonicalAddress(a)) === JSON.stringify(canonicalAddress(b));

type Prepared = {
  kind: ProfileChangeKind;
  statutoryType: StatutoryIdType | null;
  proposed: Prisma.InputJsonValue;
  lines: ProfileChangeLine[];
};

/**
 * Validates the input against the employee's current record and builds what is stored: the sealed proposal and the
 * masked lines. A change to the value already on record is refused, so nobody approves a no-op.
 */
const prepare = async (tx: TenantTransactionClient, tenantId: string, employeeId: string, input: ProfileChangeInput, previousProposal?: Prisma.JsonValue): Promise<Prepared> => {
  switch (input.kind) {
    case "bank_account": {
      const current = await tx.bankAccount.findFirst({ where: { employeeId, isPrimary: true, status: "active" } });
      const next = input.bankAccount;
      if (current && current.accountLast4 === next.accountNumber.slice(-4) && current.bankName === next.bankName && current.holderName === next.holderName) {
        // Last four alone cannot prove the number is the same; the bank and holder matching too is close enough to ask.
        const currentNumber = current.accountNumber ? decryptField(current.accountNumber as unknown as EncryptedField, { table: "BankAccount", column: "accountNumber", tenantId }, fieldKeyProvider) : null;
        if (currentNumber === next.accountNumber) throw new AppError(400, "VALIDATION_ERROR", "This is already your bank account on record", "accountNumber");
      }
      const previousId = previousProposal && typeof previousProposal === "object" && !Array.isArray(previousProposal)
        ? (previousProposal as Record<string, unknown>).pendingBankAccountId
        : null;
      const pending = typeof previousId === "string"
        ? await tx.bankAccount.update({ where: { id: previousId }, data: {
            accountNumber: sealBank(tenantId, "accountNumber", next.accountNumber) as unknown as Prisma.InputJsonValue,
            accountLast4: next.accountNumber.slice(-4),
            ifsc: sealBank(tenantId, "ifsc", next.ifsc) as unknown as Prisma.InputJsonValue,
            bankName: next.bankName, holderName: next.holderName, effectiveFrom: new Date(`${next.effectiveFrom}T00:00:00.000Z`),
          }, select: { id: true } })
        : await tx.bankAccount.create({ data: {
            tenantId, employeeId,
            accountNumber: sealBank(tenantId, "accountNumber", next.accountNumber) as unknown as Prisma.InputJsonValue,
            accountLast4: next.accountNumber.slice(-4),
            ifsc: sealBank(tenantId, "ifsc", next.ifsc) as unknown as Prisma.InputJsonValue,
            bankName: next.bankName, holderName: next.holderName, isPrimary: false, status: "pending",
            effectiveFrom: new Date(`${next.effectiveFrom}T00:00:00.000Z`),
          }, select: { id: true } });
      const proposed: ProposedBank = { pendingBankAccountId: pending.id };
      return {
        kind: "bank_account",
        statutoryType: null,
        proposed: proposed as unknown as Prisma.InputJsonValue,
        lines: [
          { label: "Account number", from: masked(current?.accountLast4), to: masked(next.accountNumber.slice(-4)) },
          // An IFSC is protected like the number (spec 26); the approver checks it against the proof, not on screen.
          { label: "IFSC", from: current ? "On record" : null, to: "New IFSC provided" },
          { label: "Bank", from: current?.bankName ?? null, to: next.bankName },
          { label: "Account holder", from: current?.holderName ?? null, to: next.holderName },
          { label: "Salary paid here from", from: null, to: next.effectiveFrom },
        ],
      };
    }
    case "legal_name": {
      const employee = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { name: true } });
      if (employee.name === input.name) throw new AppError(400, "VALIDATION_ERROR", "This is already your name on record", "name");
      const proposed: ProposedName = { name: input.name };
      return { kind: "legal_name", statutoryType: null, proposed, lines: [{ label: "Legal name", from: employee.name, to: input.name }] };
    }
    case "statutory_id": {
      const formatError = statutoryIdError(input.type, input.statutoryId.idNumber);
      if (formatError) throw new AppError(400, "VALIDATION_ERROR", formatError, "idNumber");
      const expiresOn = input.type === "passport" ? input.statutoryId.expiresOn : null;
      const current = await tx.statutoryIdentifier.findFirst({ where: { employeeId, type: input.type } });
      const label = STATUTORY_ID_LABELS[input.type];
      const proposed: ProposedStatutory = { idNumber: seal(tenantId, "proposed.idNumber", input.statutoryId.idNumber), expiresOn };
      const lines: ProfileChangeLine[] = [{ label: `${label} number`, from: masked(current?.last4), to: masked(input.statutoryId.idNumber.slice(-4)) }];
      if (input.type === "passport") lines.push({ label: "Passport expires", from: current?.expiresOn?.toISOString().slice(0, 10) ?? null, to: expiresOn });
      return { kind: "statutory_id", statutoryType: input.type, proposed: proposed as unknown as Prisma.InputJsonValue, lines };
    }
    case "address": {
      const employee = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { currentAddress: true, permanentAddress: true } });
      const before = { currentAddress: parseAddress(employee.currentAddress), permanentAddress: parseAddress(employee.permanentAddress) };
      // A null side means "leave this address as it is".
      const proposed: ProposedAddress = { currentAddress: canonicalAddress(input.currentAddress), permanentAddress: canonicalAddress(input.permanentAddress) };
      const lines: ProfileChangeLine[] = [];
      if (proposed.currentAddress && !sameAddress(before.currentAddress, proposed.currentAddress)) {
        lines.push({ label: "Current address", from: formatAddress(before.currentAddress), to: formatAddress(proposed.currentAddress) });
      }
      if (proposed.permanentAddress && !sameAddress(before.permanentAddress, proposed.permanentAddress)) {
        lines.push({ label: "Permanent address", from: formatAddress(before.permanentAddress), to: formatAddress(proposed.permanentAddress) });
      }
      if (lines.length === 0) throw new AppError(400, "VALIDATION_ERROR", "This is already your address on record", "currentAddress");
      return { kind: "address", statutoryType: null, proposed: proposed as unknown as Prisma.InputJsonValue, lines };
    }
  }
};

/** The engine's payload: what a chain condition or the inbox may know. Never a value. */
const payloadFor = (prepared: Prepared): Record<string, string> => ({
  kind: prepared.kind,
  ...(prepared.statutoryType ? { idType: prepared.statutoryType } : {}),
});

// ─── Reading ────────────────────────────────────────────────────────────────────────────────────

const ITEM_SELECT = {
  id: true,
  kind: true,
  statutoryType: true,
  status: true,
  summary: true,
  createdAt: true,
  decidedAt: true,
  employeeId: true,
  requesterUserId: true,
} as const satisfies Prisma.ProfileChangeSelect;

type ItemRow = Prisma.ProfileChangeGetPayload<{ select: typeof ITEM_SELECT }>;

const parseLines = (value: Prisma.JsonValue): ProfileChangeLine[] => (Array.isArray(value) ? (value as unknown as ProfileChangeLine[]) : []);

const labelOf = (row: Pick<ItemRow, "kind" | "statutoryType">): string =>
  row.kind === "statutory_id" && row.statutoryType ? STATUTORY_ID_LABELS[row.statutoryType] : PROFILE_CHANGE_LABELS[row.kind];

/** The newest request behind each change; a change has exactly one (resubmits reuse it). */
const requestIdsFor = async (client: Pick<TenantTransactionClient, "approvalRequest">, ids: string[]): Promise<Map<string, string>> => {
  if (ids.length === 0) return new Map();
  const rows = await client.approvalRequest.findMany({
    where: { sourceType: PROFILE_CHANGE_TYPE, sourceId: { in: ids } },
    select: { id: true, sourceId: true },
    orderBy: { submittedAt: "asc" },
  });
  return new Map(rows.map((row) => [row.sourceId, row.id]));
};

const toItem = (row: ItemRow, requestId: string | null): ProfileChangeItem => ({
  id: row.id,
  kind: row.kind,
  label: labelOf(row),
  statutoryType: row.statutoryType,
  status: row.status as ProfileChangeStatus,
  requestId,
  lines: parseLines(row.summary),
  createdAt: row.createdAt.toISOString(),
  decidedAt: row.decidedAt?.toISOString() ?? null,
});

const requireEmployee = (ctx: SelfServiceContext): string => {
  if (!ctx.access.employeeId) throw new AppError(403, "FORBIDDEN", "Only a login linked to an employee record can request changes to it");
  return ctx.access.employeeId;
};

/** The caller's own change requests, newest first. */
export const listMyProfileChanges = async (ctx: SelfServiceContext): Promise<ProfileChangeListResponse> => {
  const rows = await tenantPrisma.profileChange.findMany({
    where: { requesterUserId: ctx.userId },
    select: ITEM_SELECT,
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const requests = await requestIdsFor(tenantPrisma, rows.map((row) => row.id));
  return { items: rows.map((row) => toItem(row, requests.get(row.id) ?? null)) };
};

/**
 * One change request: its requester, or anyone who may see the approval request behind it (its approvers, their
 * delegates on the covered days, HR and auditors). Everyone else — another tenant's user included — gets a 404.
 */
export const getProfileChange = async (id: string, ctx: SelfServiceContext): Promise<ProfileChangeItem> => {
  const row = await tenantPrisma.profileChange.findUnique({ where: { id }, select: ITEM_SELECT });
  if (!row) throw notFound();
  const requestId = (await requestIdsFor(tenantPrisma, [id])).get(id) ?? null;
  if (row.requesterUserId !== ctx.userId) {
    const request = requestId ? await tenantPrisma.approvalRequest.findUnique({ where: { id: requestId }, include: { steps: true } }) : null;
    if (!request || !(await canSeeRequest(tenantPrisma, ctx.access, request, request.steps))) throw notFound();
  }
  const item = toItem(row, requestId);
  const canReadPersonal = await canReachEmployee(tenantPrisma, ctx.access, "employee:read-personal", row.employeeId);
  const canReadEmployee = await canReachEmployee(tenantPrisma, ctx.access, "employee:read", row.employeeId);
  if (!canReadPersonal || !canReadEmployee) {
    item.lines = item.lines.map((line) => {
      if (!canReadEmployee && line.label === "Legal name") return { ...line, from: "On file", to: "Updated name provided" };
      if (!canReadPersonal && (line.label === "Current address" || line.label === "Permanent address")) return { ...line, from: line.from ? "On file" : null, to: "Updated address provided" };
      return line;
    });
  }
  return item;
};

// ─── Submitting ─────────────────────────────────────────────────────────────────────────────────

const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

const alreadyOpen = (): AppError =>
  new AppError(409, "CONFLICT", "You already have a request for this change waiting. Withdraw it or wait for a decision before asking again.");

const auditChange = (tx: TenantTransactionClient, tenantId: string, actorUserId: string, id: string, action: string, diff: AuditDiff, reason?: string | null) =>
  writeAudit(tx, { tenantId, actorUserId, action, recordType: "ProfileChange", recordId: id, diff, reason: reason ?? undefined });

/** Submits a change to the caller's own record. 409 when one of the same kind is already open or no chain is published. */
export const submitProfileChange = async (input: ProfileChangeInput, ctx: SelfServiceContext): Promise<ProfileChangeItem> => {
  const employeeId = requireEmployee(ctx);
  let id: string;
  try {
    id = await tenantTransaction(async (tx) => {
      const prepared = await prepare(tx, ctx.tenantId, employeeId, input);
      const change = await tx.profileChange.create({
        data: {
          tenantId: ctx.tenantId,
          employeeId,
          requesterUserId: ctx.userId,
          kind: prepared.kind,
          statutoryType: prepared.statutoryType,
          proposed: prepared.proposed,
          summary: prepared.lines as unknown as Prisma.InputJsonValue,
          status: "pending",
        },
      });
      await submitApproval(tx, {
        requestType: PROFILE_CHANGE_TYPE,
        sourceType: PROFILE_CHANGE_TYPE,
        sourceId: change.id,
        requester: { userId: ctx.userId, employeeId },
        payload: payloadFor(prepared),
      });
      await auditChange(tx, ctx.tenantId, ctx.userId, change.id, "profile_change.submit", {
        kind: { from: null, to: prepared.kind },
        fields: { from: null, to: prepared.lines.map((line) => line.label) },
      });
      return change.id;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw alreadyOpen();
    throw err;
  }
  return getProfileChange(id, ctx);
};

/** Save the explicitly low-risk phone field on the caller's own record, with duplicate checks and an audit row. */
export const updateMyPhone = async (input: SelfServicePhoneInput, ctx: SelfServiceContext): Promise<void> => {
  const employeeId = requireEmployee(ctx);
  await tenantTransaction(async (tx) => {
    // The mobile number is part of the personal section, so the same `employee:write` reach that edits the rest of it
    // decides it. Being this employee is not enough: a role whose personal write is `none` keeps the number read-only.
    if (!(await canReachEmployee(tx, ctx.access, "employee:write", employeeId))) {
      throw new AppError(403, "FORBIDDEN", "You do not have permission to change your mobile number");
    }
    const employee = await tx.employee.findUnique({ where: { id: employeeId }, select: { phone: true } });
    if (!employee) throw notFound();
    if (employee.phone === input.phone) return;
    const duplicate = input.phone
      ? await checkContactDuplicates(tx, ctx.tenantId, { employeeId, phone: input.phone, emails: [] }, { acknowledgeDuplicate: input.acknowledgeDuplicate, duplicateReason: input.duplicateReason ?? null })
      : null;
    await tx.employee.update({ where: { id: employeeId }, data: { phone: input.phone } });
    await writeAudit(tx, {
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: "employee.phone_self_update",
      recordType: "Employee",
      recordId: employeeId,
      diff: { phone: { from: employee.phone, to: input.phone } },
      reason: duplicate?.reason,
    });
  });
};

/** After a send-back: the requester corrects the values and the same request starts a new round. */
export const resubmitProfileChange = async (id: string, input: ProfileChangeInput, ctx: SelfServiceContext): Promise<ProfileChangeItem> => {
  const employeeId = requireEmployee(ctx);
  await tenantTransaction(async (tx) => {
    const change = await tx.profileChange.findUnique({ where: { id } });
    if (!change || change.requesterUserId !== ctx.userId) throw notFound();
    if (change.status !== "sent_back") throw new AppError(409, "CONFLICT", "Only a request that was sent back to you can be changed and resubmitted");
    if (input.kind !== change.kind || (input.kind === "statutory_id" && input.type !== change.statutoryType)) {
      throw new AppError(400, "VALIDATION_ERROR", "A resubmitted request must change the same thing as the original", "kind");
    }
    const prepared = await prepare(tx, ctx.tenantId, employeeId, input, change.proposed);
    const requestId = (await requestIdsFor(tx, [id])).get(id);
    if (!requestId) throw notFound();
    await tx.profileChange.update({
      where: { id },
      data: { proposed: prepared.proposed, summary: prepared.lines as unknown as Prisma.InputJsonValue, status: "pending" },
    });
    await resubmitApproval(tx, requestId, { userId: ctx.userId, employeeId }, payloadFor(prepared));
    await auditChange(tx, ctx.tenantId, ctx.userId, id, "profile_change.resubmit", {
      status: { from: "sent_back", to: "pending" },
      fields: { from: null, to: prepared.lines.map((line) => line.label) },
    });
  });
  return getProfileChange(id, ctx);
};

// ─── Outcomes ───────────────────────────────────────────────────────────────────────────────────

const lockChange = async (tx: TenantTransactionClient, id: string) => {
  const change = await tx.profileChange.findUnique({ where: { id } });
  if (!change) throw new Error(`Profile change ${id} behind an approval request does not exist`);
  return change;
};

/** Applies an approved change to the employee record, with the record's own audit rows. */
const apply = async (outcome: ApprovalOutcomeContext): Promise<void> => {
  const { tx, tenantId, request, actorUserId } = outcome;
  const change = await lockChange(tx, request.sourceId);
  if (change.status !== "pending") throw new Error(`Profile change ${change.id} is ${change.status}, not pending`);
  const writer = { tenantId, actorUserId };
  const employeeId = change.employeeId;

  switch (change.kind) {
    case "bank_account": {
      const p = change.proposed as unknown as ProposedBank;
      const previous = await tx.bankAccount.findFirst({ where: { employeeId, isPrimary: true, status: "active" } });
      if (previous) await tx.bankAccount.update({ where: { id: previous.id }, data: { isPrimary: false, status: "replaced" } });
      const pending = await tx.bankAccount.findFirst({ where: { id: p.pendingBankAccountId, employeeId, status: "pending" } });
      if (!pending) throw new Error(`Pending bank account ${p.pendingBankAccountId} is missing`);
      await tx.bankAccount.update({ where: { id: pending.id }, data: { isPrimary: true, status: "active" } });
      await writeAudit(tx, { tenantId, actorUserId, action: "bank_account.create", recordType: "Employee", recordId: employeeId, diff: {
        accountNumber: { from: previous ? "[protected]" : null, to: "[protected]" },
        ifsc: { from: previous ? "[protected]" : null, to: "[protected]" },
        accountLast4: { from: previous?.accountLast4 ?? null, to: pending.accountLast4 },
        bankName: { from: previous?.bankName ?? null, to: pending.bankName },
        holderName: { from: previous?.holderName ?? null, to: pending.holderName },
      } });
      break;
    }
    case "statutory_id": {
      const p = change.proposed as unknown as ProposedStatutory;
      // Refuses a number another employee now holds (EMP-006): the approval rolls back and the approver sees why.
      await writeStatutoryId(tx, writer, employeeId, change.statutoryType!, { idNumber: unseal(tenantId, "proposed.idNumber", p.idNumber), expiresOn: p.expiresOn });
      break;
    }
    case "legal_name": {
      const p = change.proposed as unknown as ProposedName;
      const before = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { name: true } });
      await tx.employee.update({ where: { id: employeeId }, data: { name: p.name } });
      await writeAudit(tx, { tenantId, actorUserId, action: "employee.update", recordType: "Employee", recordId: employeeId, diff: { name: { from: before.name, to: p.name } } });
      break;
    }
    case "address": {
      const p = change.proposed as unknown as ProposedAddress;
      const before = await tx.employee.findUniqueOrThrow({ where: { id: employeeId }, select: { currentAddress: true, permanentAddress: true } });
      const diff: AuditDiff = {};
      const data: Prisma.EmployeeUpdateInput = {};
      if (p.currentAddress) {
        data.currentAddress = p.currentAddress as unknown as Prisma.InputJsonValue;
        diff.currentAddress = { from: parseAddress(before.currentAddress), to: p.currentAddress };
      }
      if (p.permanentAddress) {
        data.permanentAddress = p.permanentAddress as unknown as Prisma.InputJsonValue;
        diff.permanentAddress = { from: parseAddress(before.permanentAddress), to: p.permanentAddress };
      }
      await tx.employee.update({ where: { id: employeeId }, data });
      await writeAudit(tx, { tenantId, actorUserId, action: "employee.personal_update", recordType: "Employee", recordId: employeeId, diff });
      break;
    }
  }
  await close(outcome, "approved");
};

/** Records the outcome on the change. A closed change keeps its masked summary and drops the sealed values. */
const close = async (outcome: ApprovalOutcomeContext, status: Exclude<ProfileChangeStatus, "pending">): Promise<void> => {
  const { tx, tenantId, request, actorUserId, comment } = outcome;
  const change = await lockChange(tx, request.sourceId);
  const closing = status !== "sent_back";
  if (closing && change.kind === "bank_account") {
    const proposed = change.proposed as unknown as ProposedBank;
    const terminalBankStatus = status === "withdrawn" ? "withdrawn" : "rejected";
    await tx.bankAccount.updateMany({ where: { id: proposed.pendingBankAccountId, status: "pending" }, data: { status: terminalBankStatus } });
  }
  await tx.profileChange.update({
    where: { id: change.id },
    data: { status, ...(closing ? { decidedAt: new Date(), proposed: {} } : {}) },
  });
  await auditChange(tx, tenantId, actorUserId, change.id, `profile_change.${status}`, { status: { from: change.status, to: status } }, comment);
};

/** Registers `profile_change` with the approval engine. Called by createApp(); safe to call more than once. */
export const registerProfileChangeSource = (): void => {
  if (isApprovalSourceRegistered(PROFILE_CHANGE_TYPE)) return;
  registerApprovalOutcome(PROFILE_CHANGE_TYPE, {
    onApproved: apply,
    onRejected: (outcome) => close(outcome, "rejected"),
    onSentBack: (outcome) => close(outcome, "sent_back"),
    onWithdrawn: (outcome) => close(outcome, "withdrawn"),
  });
};

// The items of a joining form (spec 46, ONB-001): the spec 34 record sections and the mandatory documents a joiner may
// upload (spec 36). Each has a verification status held in `JoiningFormItem`; the data itself stays where it always
// lives. Shared by the joiner's form and HR's joining view, so both read the same statuses.
import {
  DOCUMENT_ITEM_PREFIX,
  JOINING_SECTION_KEYS,
  JOINING_SECTION_LABELS,
  documentItemKey,
  type JoiningFormItemView,
  type JoiningItemStatus,
} from "@hrms/shared";
import type { Permission } from "../../lib/access/rbac.js";
import { addDaysToIso } from "../../lib/dates.js";
import type { TenantTransactionClient } from "../../lib/tenant-scope.js";

type Tx = TenantTransactionClient;

/** Task source types written by this module (TSK-006). */
export const ONBOARDING_TASK_SOURCE = "onboarding";
export const JOINING_FORM_TASK_SOURCE = "joining_form";

export type CatalogueItem = { key: string; label: string; kind: "section" | "document"; documentTypeId: string | null };

/** The joiner's items: every section, then every active mandatory document type the employee may upload. */
export const joiningCatalogue = async (tx: Pick<Tx, "documentType">): Promise<CatalogueItem[]> => {
  const types = await tx.documentType.findMany({
    where: { isMandatory: true, status: "active", employeeCanUpload: true },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });
  return [
    ...JOINING_SECTION_KEYS.map((key) => ({ key, label: JOINING_SECTION_LABELS[key], kind: "section" as const, documentTypeId: null })),
    ...types.map((type) => ({ key: documentItemKey(type.id), label: type.name, kind: "document" as const, documentTypeId: type.id })),
  ];
};

export const documentTypeIdOf = (key: string): string | null => (key.startsWith(DOCUMENT_ITEM_PREFIX) ? key.slice(DOCUMENT_ITEM_PREFIX.length) : null);

/**
 * The field permission HR needs, on top of `onboarding:manage`, to verify or return an item: the protected sections
 * keep spec 27's protection — `onboarding:manage` never implies a field grant.
 */
export const VERIFY_FIELD_PERMISSION: Partial<Record<string, Permission>> = {
  bank: "field:bank:write",
  statutory: "field:statutory_id:write",
  dependents: "field:medical:write",
};

/**
 * The read permission a reviewer must also hold before verifying the same item (spec 46): nobody verifies a value they
 * cannot see. A document needs `document:view` the same way.
 */
export const VERIFY_FIELD_READ_PERMISSION: Partial<Record<string, Permission>> = {
  bank: "field:bank:read",
  statutory: "field:statutory_id:read",
  dependents: "field:medical:read",
};

/** Every permission (beyond `onboarding:manage`) that verifying or returning an item needs: its read and its write. */
export const verifyPermissionsOf = (key: string): Permission[] => {
  const isDocument = documentTypeIdOf(key) !== null;
  const read = isDocument ? "document:view" : VERIFY_FIELD_READ_PERMISSION[key];
  const write = VERIFY_FIELD_PERMISSION[key];
  return [read, write].filter((permission): permission is Permission => permission !== undefined);
};

/** The last day the joiner may change the form: `joiningFormDays` after the joining date. */
export const formClosesOn = (joiningDate: string, joiningFormDays: number): string => addDaysToIso(joiningDate, joiningFormDays);

/** Which items the joiner has entered something for. Read-only, one query per kind. */
export const itemsWithData = async (tx: Tx, employeeId: string, pendingBankAccountId: string | null): Promise<Set<string>> => {
  const employee = await tx.employee.findUniqueOrThrow({
    where: { id: employeeId },
    select: {
      dateOfBirth: true,
      gender: true,
      maritalStatus: true,
      nationality: true,
      fatherName: true,
      phone: true,
      personalEmail: true,
      currentAddress: true,
      permanentAddress: true,
      _count: { select: { education: true, statutoryIds: true } },
    },
  });
  const contacts = await tx.dependentContact.groupBy({ by: ["kind"], where: { employeeId }, _count: { _all: true } });
  const countOf = (kind: "emergency" | "dependent") => contacts.find((row) => row.kind === kind)?._count._all ?? 0;
  const bank = pendingBankAccountId
    ? await tx.bankAccount.findFirst({ where: { id: pendingBankAccountId, employeeId, status: { in: ["pending", "active"] } }, select: { id: true } })
    : await tx.bankAccount.findFirst({ where: { employeeId, isPrimary: true, status: "active" }, select: { id: true } });
  const documents = await tx.document.findMany({
    where: { employeeId, status: { in: ["clean", "pending_scan"] } },
    select: { typeId: true },
    distinct: ["typeId"],
  });

  const present = new Set<string>();
  if ([employee.dateOfBirth, employee.gender, employee.maritalStatus, employee.nationality, employee.fatherName].some((value) => value !== null)) present.add("personal");
  if (employee.phone || employee.personalEmail) present.add("contact");
  if (employee.currentAddress !== null || employee.permanentAddress !== null) present.add("addresses");
  if (employee._count.education > 0) present.add("education");
  if (countOf("emergency") > 0) present.add("emergency_contacts");
  // "No dependents" is a real answer, so the section can always be submitted.
  present.add("dependents");
  if (bank) present.add("bank");
  if (employee._count.statutoryIds > 0) present.add("statutory");
  for (const document of documents) present.add(documentItemKey(document.typeId));
  return present;
};

export type ItemRow = {
  itemKey: string;
  status: JoiningItemStatus;
  submittedAt: Date | null;
  verifiedAt: Date | null;
  returnedAt: Date | null;
  returnReason: string | null;
  pendingBankAccountId: string | null;
};

export const toItemViews = (catalogue: readonly CatalogueItem[], rows: readonly ItemRow[], present: ReadonlySet<string>): JoiningFormItemView[] => {
  const byKey = new Map(rows.map((row) => [row.itemKey, row]));
  return catalogue.map((item) => {
    const row = byKey.get(item.key);
    return {
      key: item.key,
      label: item.label,
      kind: item.kind,
      status: row?.status ?? "not_started",
      submittedAt: row?.submittedAt?.toISOString() ?? null,
      verifiedAt: row?.verifiedAt?.toISOString() ?? null,
      returnedAt: row?.returnedAt?.toISOString() ?? null,
      returnReason: row?.status === "returned" ? row.returnReason : null,
      hasData: present.has(item.key),
    };
  });
};

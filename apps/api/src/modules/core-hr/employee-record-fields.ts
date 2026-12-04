// The protected parts of the employee record (spec 34), registered with spec 27's field-protection registry. Registering
// is what makes `writeAudit` and log redaction write "[protected]" for these names, and what puts them under the
// generic "every registered shape" tests — so the names are chosen not to collide with an unrelated field elsewhere.
import type { BankAccountItem, DependentItem, StatutoryIdItem } from "@hrms/shared";
import {
  maskLastCharacters,
  maskRedacted,
  registerProtectedFieldShape,
  type ProtectedFieldSpec,
} from "../../lib/field-protection/field-protection.js";
import { maskPersonName } from "./employee-duplicates.js";

/** Only the last four of the account number and IFSC ever leave without `field:bank:read`. */
export const BANK_ACCOUNT_FIELDS: readonly ProtectedFieldSpec<BankAccountItem>[] = [
  { key: "accountNumber", group: "bank", mask: maskLastCharacters(4) },
  { key: "ifsc", group: "bank", mask: maskLastCharacters(4) },
];

export const STATUTORY_ID_FIELDS: readonly ProtectedFieldSpec<StatutoryIdItem>[] = [
  { key: "idNumber", group: "statutory_id", mask: maskLastCharacters(4) },
];

/**
 * Dependents are protected as a whole list (`field:medical`): masked, a viewer learns how many there are and how they
 * are related, with initials for names and nothing else.
 */
export const maskDependents = (value: unknown): unknown =>
  Array.isArray(value)
    ? (value as DependentItem[]).map((dependent) => ({
        id: dependent.id,
        name: maskPersonName(dependent.name),
        relationship: dependent.relationship,
        phone: null,
        dateOfBirth: null,
        isMedicalRelevant: null,
      }))
    : maskRedacted();

export type DependentsSection = { dependents: DependentItem[] };

/** Disability status is protected as `field:medical` (the Add Employee wizard): masked, a viewer learns only that a value exists. */
export type DisabilitySection = { disabilityStatus: string | null };
export const DISABILITY_FIELDS: readonly ProtectedFieldSpec<DisabilitySection>[] = [
  { key: "disabilityStatus", group: "medical", mask: () => maskRedacted() },
];

export const DEPENDENT_FIELDS: readonly ProtectedFieldSpec<DependentsSection>[] = [
  { key: "dependents", group: "medical", mask: maskDependents },
];

registerProtectedFieldShape({ name: "BankAccountItem", fields: BANK_ACCOUNT_FIELDS });
registerProtectedFieldShape({ name: "StatutoryIdItem", fields: STATUTORY_ID_FIELDS });
registerProtectedFieldShape({ name: "EmployeeDependents", fields: DEPENDENT_FIELDS });
registerProtectedFieldShape({ name: "EmployeeDisability", fields: DISABILITY_FIELDS });

// The personal profile as a holder of `employee:read-personal` at `masked` sees it (the Auditor; spec 42 D3a). The
// viewer learns that a value exists, never what it is: every set text value reads as the redaction mark, every
// address keeps its shape with each part redacted, and the enum-typed values (gender, marital status) are withheld
// entirely, because a mark cannot stand in for a choice. Education and emergency contacts are not returned at this
// level at all (the record service omits them). Pure, so the rule is unit-tested without a database.
import type { EmployeeAddress, EmployeePersonal } from "@hrms/shared";
import { maskRedacted } from "../../lib/field-protection/field-protection.js";

const maskedText = (value: string | null): string | null => (value === null ? null : maskRedacted());

const maskedAddress = (address: EmployeeAddress | null): EmployeeAddress | null =>
  address === null
    ? null
    : {
        line1: maskRedacted(),
        line2: address.line2 === null || address.line2 === undefined ? null : maskRedacted(),
        city: maskRedacted(),
        state: maskRedacted(),
        postalCode: maskRedacted(),
        country: maskRedacted(),
      };

export const maskPersonalProfile = (personal: EmployeePersonal): EmployeePersonal => ({
  dateOfBirth: maskedText(personal.dateOfBirth),
  gender: null,
  personalEmail: maskedText(personal.personalEmail),
  maritalStatus: null,
  nationality: maskedText(personal.nationality),
  fatherName: maskedText(personal.fatherName),
  currentAddress: maskedAddress(personal.currentAddress),
  permanentAddress: maskedAddress(personal.permanentAddress),
});

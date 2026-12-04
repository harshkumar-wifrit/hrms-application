// A fixture only — spec 27 builds the mechanism before anything on `Employee` needs it (spec 34 is its
// first real user). Registering it exercises `shapeFields` against a real `ProtectedFieldShape` the same
// way a later spec's real one will, so `field-protection.test.ts`'s generic walk has something to walk.
import { maskLastCharacters, maskRedacted, registerProtectedFieldShape, type ProtectedFieldSpec } from "../../lib/field-protection/field-protection.js";

export type SensitiveFixtureRecord = {
  id: string;
  name: string; // not protected — the control field the tests check is never touched
  salaryMonthly: string;
  bankAccountNumber: string;
  panNumber: string;
  medicalNote: string;
  disciplinaryNote: string;
};

export const SENSITIVE_FIXTURE_FIELDS: readonly ProtectedFieldSpec<SensitiveFixtureRecord>[] = [
  { key: "salaryMonthly", group: "salary", mask: maskRedacted },
  { key: "bankAccountNumber", group: "bank", mask: maskLastCharacters(4) },
  { key: "panNumber", group: "statutory_id", mask: maskLastCharacters(4) },
  { key: "medicalNote", group: "medical", mask: maskRedacted },
  { key: "disciplinaryNote", group: "disciplinary", mask: maskRedacted },
];

registerProtectedFieldShape<SensitiveFixtureRecord>({ name: "SensitiveFixtureRecord", fields: SENSITIVE_FIXTURE_FIELDS });

export const sensitiveFixtureRecord = (overrides: Partial<SensitiveFixtureRecord> = {}): SensitiveFixtureRecord => ({
  id: "fixture-1",
  name: "Jane Doe",
  salaryMonthly: "85000",
  bankAccountNumber: "000111222333",
  panNumber: "ABCDE1234F",
  medicalNote: "No known conditions",
  disciplinaryNote: "No disciplinary record",
  ...overrides,
});

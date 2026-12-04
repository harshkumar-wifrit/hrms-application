// The Add Employee wizard's single submission. One transaction creates the employee and every
// section the form sent; any refusal or failure rolls the whole thing back, so no half-made employee is ever left.
//
// Order of checks:
//   1. Per-section permission pre-check (before any write). A section the caller may not write is refused with the
//      usual 403 and a `sensitive.denied` row — nothing is created.
//   2. Inside the transaction: the employee (code generation, placement and duplicate checks as for a normal create),
//      then the personal section, disability, bank and identifiers, each through the same writer its own route uses,
//      so each keeps its own audit row and its encryption.
//   3. Scope: each protected section re-checks reach to the new employee inside the transaction (assertSectionWritable),
//      so a department- or branch-scoped role cannot write outside its scope even though the pre-check passed.
import type { EmployeeListItem, EmployeeOnboardingInput } from "@hrms/shared";
import { onboardingWriteGroups, type ProtectedWriteGroup } from "./employee-onboarding-sections.js";
import { Prisma } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { requireFieldAccess } from "../../lib/field-protection/field-protection.js";
import { tenantTransaction } from "../../lib/tenant-scope.js";
import { createEmployeeInTransaction, isSerializationFailure, type MutationContext } from "./employee-service.js";
import {
  assertSectionWritable,
  saveStatutoryIdInTransaction,
  writeDisabilityStatus,
  writeNewPrimaryBankAccount,
  writePersonal,
  type RecordContext,
} from "./employee-record-service.js";

const ROUTE = "POST /api/core-hr/employees/onboarding";

/**
 * The audit actions one submission can write, each by the writer it reuses. The integration suite asserts them
 * (employee-onboarding.int.test.ts); the audit-route registry checks this file names them.
 */
export const ONBOARDING_RECORD_TYPE = "Employee";

export const ONBOARDING_AUDIT_ACTIONS = [
  "employee.create",
  "employee.personal_update",
  "employee.disability_update",
  "bank_account.create",
  "statutory_id.create",
] as const;

/**
 * Refuses before anything is written if the caller lacks the field permission for any section the submission carries.
 * A `FieldGrant` lifts reads only (spec 27), so none is passed here: an ad-hoc grant cannot authorise a write.
 */
const assertSectionsPermitted = async (input: EmployeeOnboardingInput, ctx: MutationContext): Promise<void> => {
  for (const group of onboardingWriteGroups(input)) {
    await requireFieldAccess({
      access: ctx.access,
      activeGrantGroups: new Set(),
      group,
      mode: "write",
      tenantId: ctx.tenantId,
      actorUserId: ctx.actorUserId,
      route: ROUTE,
    });
  }
};

const isUniqueViolation = (err: unknown): boolean => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

/**
 * Creates the employee and its sections atomically. Returns the employee as the directory shows it.
 * A unique violation that is not caught earlier (a PAN, UAN or code saved by another request at the same moment) becomes
 * a retryable 409 — nothing of this submission is kept.
 */
export const onboardEmployee = async (input: EmployeeOnboardingInput, ctx: MutationContext): Promise<EmployeeListItem> => {
  await assertSectionsPermitted(input, ctx);
  const recordCtx: RecordContext = { tenantId: ctx.tenantId, actorUserId: ctx.actorUserId, access: ctx.access };

  try {
    return await tenantTransaction(async (tx) => {
      const created = await createEmployeeInTransaction(tx, input.employee, ctx);
      const id = created.id;

      if (input.personal) {
        await assertSectionWritable(tx, recordCtx, id, "employee:write");
        await writePersonal(tx, recordCtx, id, input.personal);
      }
      if (input.disabilityStatus !== null) {
        await writeDisabilityStatus(tx, recordCtx, id, input.disabilityStatus);
      }
      if (input.bank) {
        await assertSectionWritable(tx, recordCtx, id, "field:bank:write");
        await writeNewPrimaryBankAccount(tx, recordCtx, id, input.bank);
      }
      for (const identifier of input.statutoryIds) {
        await saveStatutoryIdInTransaction(tx, id, identifier.type, { idNumber: identifier.idNumber, expiresOn: identifier.expiresOn }, recordCtx);
      }
      return created;
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new AppError(409, "CONFLICT", "The employee code, PAN or UAN was saved by someone else at the same moment. Check the details and try again.");
    }
    if (isSerializationFailure(err)) {
      throw new AppError(409, "CONFLICT", "Another change was saved at the same time. Try again.");
    }
    throw err;
  }
};

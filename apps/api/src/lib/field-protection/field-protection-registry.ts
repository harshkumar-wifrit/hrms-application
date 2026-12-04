// The registry half of field-protection.ts, split out so `audit.ts` can read `protectedFieldNames()` for
// its own redaction without creating a cycle (`field-protection.ts` → `audit.ts` for `writeAudit`, and
// `audit.ts` → this file, never back to `field-protection.ts`). Re-exported from `field-protection.ts`,
// which is still where everything else should import this from.
import type { FieldGroup } from "@hrms/shared";

/** One protected field on an entity shape: which group it belongs to, and how to render it when masked. */
export type ProtectedFieldSpec<T> = {
  key: keyof T & string;
  group: FieldGroup;
  /** Only called when the field resolves to `masked`. Receives the real (already decrypted) value. */
  mask: (value: NonNullable<T[keyof T]>) => unknown;
};

/** A named, registered set of protected fields for one response shape — see `PROTECTED_FIELD_SHAPES`. */
export type ProtectedFieldShape<T> = {
  /** For a failing assertion's message, e.g. "SensitiveFixtureRecord". Not persisted anywhere. */
  name: string;
  fields: readonly ProtectedFieldSpec<T>[];
};

/**
 * Every response shape that declares protected fields, across every module. `field-protection.test.ts`
 * walks this list and fails if `shapeFields` cannot correctly shape one of them — so a later spec that
 * registers its entity here automatically gets that same coverage from the day it is added, instead of
 * relying on someone remembering to write the test by hand.
 */
export const PROTECTED_FIELD_SHAPES: ProtectedFieldShape<never>[] = [];

export const registerProtectedFieldShape = <T>(shape: ProtectedFieldShape<T>): void => {
  PROTECTED_FIELD_SHAPES.push(shape as unknown as ProtectedFieldShape<never>);
};

/** Every field name any registered shape protects — `writeAudit` and log redaction key off this, not off
 * a hardcoded list, so a shape registered anywhere is covered everywhere without a second list to update. */
export const protectedFieldNames = (): ReadonlySet<string> => {
  const names = new Set<string>();
  for (const shape of PROTECTED_FIELD_SHAPES) {
    for (const field of shape.fields) names.add(field.key);
  }
  return names;
};

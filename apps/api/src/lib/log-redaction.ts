// Logger redaction for protected field names (spec 27). There is no real logger in this codebase yet
// (apps/api/src/index.ts still uses plain console.log — see its own comment), so this is the seam: the
// logger a later spec introduces calls `redactForLogging` on whatever it is about to print, and nothing
// else about this spec depends on that logger existing yet. Keys off the same registry `writeAudit` does
// (`field-protection-registry.ts`), so a shape registered anywhere is redacted everywhere, in logs and
// audit rows alike, from one list.
import { protectedFieldNames } from "./field-protection/field-protection-registry.js";

const PROTECTED_PLACEHOLDER = "[protected]";
const CIRCULAR_PLACEHOLDER = "[circular]";
const LOCATION_FIELDS = new Set(["latitude", "longitude", "coords"]);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Deep-redacts any key matching a registered protected field name. Non-object values, and anything that
 * is not one of those keys, pass through unchanged. */
export const redactForLogging = (value: unknown, seen: WeakSet<object> = new WeakSet()): unknown => {
  if (Array.isArray(value)) return value.map((item) => redactForLogging(item, seen));
  if (!isPlainObject(value)) return value;
  if (seen.has(value)) return CIRCULAR_PLACEHOLDER;
  seen.add(value);

  const protected_ = protectedFieldNames();
  const result: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    result[key] = protected_.has(key) || LOCATION_FIELDS.has(key) ? PROTECTED_PLACEHOLDER : redactForLogging(inner, seen);
  }
  return result;
};

// Random identifiers for integration-test fixtures (tenant markers, name/email/code suffixes).
//
// Ten lowercase hex characters, as before: callers parse the first eight as hex (factories.ts derives a seeded account
// number and passport from them) and slice prefixes for codes. What this adds is a guarantee: the character at index 4
// is always a hex LETTER (a–f), so the longest run of decimal digits is five. A plain `randomBytes(5).toString("hex")`
// is all digits about 0.9 % of the time, and a fixture name such as "Person 2650294639 …" then looks exactly like a bank
// account number to the tests that assert no notice, export or response carries one (`\b\d{9,18}\b`). Lowercase, so it
// can never look like a PAN (`[A-Z]{5}\d{4}[A-Z]`) either.
import { randomBytes } from "node:crypto";

const HEX_LETTERS = "abcdef";

export const fixtureId = (): string => {
  const bytes = randomBytes(6);
  const hex = bytes.subarray(0, 5).toString("hex");
  const letter = HEX_LETTERS[bytes[5]! % HEX_LETTERS.length]!;
  return `${hex.slice(0, 4)}${letter}${hex.slice(5)}`;
};

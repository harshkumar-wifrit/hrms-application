import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptField,
  encryptField,
  hashFieldValue,
  normalise,
  parseKeySpec,
  reencryptField,
  StaticKeyProvider,
  type EncryptionContext,
} from "./field-encryption.js";

const KEY_A = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="; // 32 zero bytes, base64
const KEY_B = "ZmaGaGaGaGaGaGaGaGaGaGaGaGaGaGaGaGaGaGaGaGA="; // another 32-byte key, base64
const SPEC_V1_ONLY = `v1:${KEY_A}`;
const SPEC_V1_AND_V2 = `v1:${KEY_A},v2:${KEY_B}`;

const ctx = (overrides: Partial<EncryptionContext> = {}): EncryptionContext => ({
  table: "Employee",
  column: "salaryMonthly",
  tenantId: "tenant-a",
  ...overrides,
});

describe("encryptField / decryptField", () => {
  it("round-trips a value through the same provider and context", () => {
    const provider = new StaticKeyProvider(SPEC_V1_ONLY);
    const encrypted = encryptField("₹85,000", ctx(), provider);
    expect(decryptField(encrypted, ctx(), provider)).toBe("₹85,000");
  });

  it("fails authentication when a byte of the ciphertext is flipped", () => {
    const provider = new StaticKeyProvider(SPEC_V1_ONLY);
    const encrypted = encryptField("₹85,000", ctx(), provider);
    const bytes = Buffer.from(encrypted.ct, "base64");
    bytes[0] = bytes[0]! ^ 0xff;
    const tampered = { ...encrypted, ct: bytes.toString("base64") };
    expect(() => decryptField(tampered, ctx(), provider)).toThrow();
  });

  it("encrypts the same plaintext differently every time (random IV)", () => {
    const provider = new StaticKeyProvider(SPEC_V1_ONLY);
    const first = encryptField("₹85,000", ctx(), provider);
    const second = encryptField("₹85,000", ctx(), provider);
    expect(first.ct).not.toBe(second.ct);
    expect(first.iv).not.toBe(second.iv);
  });

  it("refuses a ciphertext moved to another row or tenant (AAD mismatch)", () => {
    const provider = new StaticKeyProvider(SPEC_V1_ONLY);
    const encrypted = encryptField("₹85,000", ctx({ tenantId: "tenant-a" }), provider);

    expect(() => decryptField(encrypted, ctx({ tenantId: "tenant-b" }), provider)).toThrow();
    expect(() => decryptField(encrypted, ctx({ column: "salaryAnnual" }), provider)).toThrow();
  });

  it("rotation: a v1 row stays readable once the provider's current version is v2, and reencryptField upgrades it", () => {
    const v1Only = new StaticKeyProvider(SPEC_V1_ONLY);
    const v1AndV2 = new StaticKeyProvider(SPEC_V1_AND_V2); // v2 is now "current" (the higher version)

    const writtenAsV1 = encryptField("₹85,000", ctx(), v1Only);
    expect(writtenAsV1.v).toBe(1);

    // Still readable under the provider that also knows v2.
    expect(decryptField(writtenAsV1, ctx(), v1AndV2)).toBe("₹85,000");

    const upgraded = reencryptField(writtenAsV1, ctx(), v1AndV2);
    expect(upgraded.v).toBe(2);
    expect(decryptField(upgraded, ctx(), v1AndV2)).toBe("₹85,000");

    // Already-current rows are returned untouched, not re-encrypted again.
    expect(reencryptField(upgraded, ctx(), v1AndV2)).toBe(upgraded);
  });
});

describe("parseKeySpec", () => {
  it("parses one or more versions", () => {
    const keys = parseKeySpec(SPEC_V1_AND_V2);
    expect([...keys.keys()].sort()).toEqual([1, 2]);
  });

  it("rejects a key that is not 32 bytes", () => {
    expect(() => parseKeySpec("v1:dG9vc2hvcnQ=")).toThrow(/32 bytes/);
  });

  it("rejects a malformed entry", () => {
    expect(() => parseKeySpec("not-a-spec")).toThrow(/Malformed/);
  });

  it("rejects an empty spec", () => {
    expect(() => parseKeySpec("")).toThrow(/no usable keys/i);
  });
});

describe("hashFieldValue", () => {
  it("is deterministic for the same value and key", () => {
    expect(hashFieldValue("Jane Doe", "hash-key-a")).toBe(hashFieldValue("Jane Doe", "hash-key-a"));
  });

  it("differs for a different key", () => {
    expect(hashFieldValue("Jane Doe", "hash-key-a")).not.toBe(hashFieldValue("Jane Doe", "hash-key-b"));
  });

  it("is not the plain SHA-256 digest of the value", () => {
    const plainDigest = createHash("sha256").update(normalise("Jane Doe")).digest("base64");
    expect(hashFieldValue("Jane Doe", "hash-key-a")).not.toBe(plainDigest);
  });

  it("normalises before hashing, so case and surrounding space do not change the result", () => {
    expect(hashFieldValue("  Jane Doe  ", "hash-key-a")).toBe(hashFieldValue("jane doe", "hash-key-a"));
  });
});

// Envelope encryption for protected fields (spec 27, PRD §13 encryption at rest). Pure crypto — no
// database, no env var reads at module load — so it is as easy to unit-test as `rbac.ts`. The one place
// that wires a real key in is `field-encryption-provider.ts`.
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32; // AES-256
const IV_BYTES = 12; // GCM's recommended nonce size

/**
 * What a ciphertext is bound to, so it cannot be copied between rows or tenants: the context is mixed in
 * as AAD, and decryption fails authentication if any part of it does not match what was encrypted.
 */
export type EncryptionContext = { table: string; column: string; tenantId: string };

/** The stored shape of one encrypted field — JSON-serialisable, so it fits a `Bytes`/`Json` column either way. */
export type EncryptedField = {
  /** Key version used to encrypt this value. Reads accept any version; writes always use the current one. */
  v: number;
  iv: string; // base64
  ct: string; // base64
  tag: string; // base64
};

export interface KeyProvider {
  /** The version new writes should use. */
  currentVersion(): number;
  /** The key for a specific version, for reading a row written under an older one. Throws if unknown. */
  keyFor(version: number): Buffer;
}

/**
 * Parses "v1:<base64>,v2:<base64>,..." into version → 32-byte key. Exported so the provider's own tests
 * (and anything that validates `FIELD_ENCRYPTION_KEYS` at startup) can reuse the same parsing and errors.
 */
export const parseKeySpec = (spec: string): ReadonlyMap<number, Buffer> => {
  const keys = new Map<number, Buffer>();
  for (const entry of spec.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const [versionPart, keyPart] = trimmed.split(":");
    if (!versionPart || !keyPart) throw new Error(`Malformed key entry (want "v<n>:<base64>"): "${trimmed}"`);
    const match = /^v?(\d+)$/i.exec(versionPart);
    if (!match) throw new Error(`Malformed key version (want "v<n>"): "${versionPart}"`);
    const version = Number(match[1]);
    const key = Buffer.from(keyPart, "base64");
    if (key.length !== KEY_BYTES) {
      throw new Error(`Key v${version} must decode to ${KEY_BYTES} bytes (AES-256), got ${key.length}`);
    }
    keys.set(version, key);
  }
  if (keys.size === 0) throw new Error("No usable keys in key spec");
  return keys;
};

/** A `KeyProvider` backed by one parsed spec. `EnvKeyProvider` (the provider file) wraps this with the env var. */
export class StaticKeyProvider implements KeyProvider {
  private readonly keys: ReadonlyMap<number, Buffer>;
  private readonly latest: number;

  constructor(spec: string) {
    this.keys = parseKeySpec(spec);
    this.latest = Math.max(...this.keys.keys());
  }

  currentVersion(): number {
    return this.latest;
  }

  keyFor(version: number): Buffer {
    const key = this.keys.get(version);
    if (!key) throw new Error(`No field encryption key for version v${version}`);
    return key;
  }
}

const buildAad = (ctx: EncryptionContext): Buffer => Buffer.from(`${ctx.table}:${ctx.column}:${ctx.tenantId}`, "utf8");

/** Encrypts with the provider's current key version. A fresh random IV each call, so the same plaintext
 * never produces the same ciphertext twice. */
export const encryptField = (plaintext: string, ctx: EncryptionContext, provider: KeyProvider): EncryptedField => {
  const version = provider.currentVersion();
  const key = provider.keyFor(version);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(buildAad(ctx));
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return { v: version, iv: iv.toString("base64"), ct: ct.toString("base64"), tag: tag.toString("base64") };
};

/** Decrypts using whichever key version the value was written with — rotation never breaks old reads.
 * The same `ctx` passed to `encryptField` is required: a mismatch (wrong table/column/tenant) fails
 * authentication, same as a flipped byte. */
export const decryptField = (encrypted: EncryptedField, ctx: EncryptionContext, provider: KeyProvider): string => {
  const key = provider.keyFor(encrypted.v);
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(encrypted.iv, "base64"));
  decipher.setAAD(buildAad(ctx));
  decipher.setAuthTag(Buffer.from(encrypted.tag, "base64"));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(encrypted.ct, "base64")), decipher.final()]);
  return plaintext.toString("utf8");
};

/**
 * Re-encrypts one value under the provider's current key version, decrypting first if it is not already
 * current. A no-op (returns the same object) when it is — the mechanism a rotation job (spec 29) runs per
 * row; this spec only builds the per-value step.
 */
export const reencryptField = (encrypted: EncryptedField, ctx: EncryptionContext, provider: KeyProvider): EncryptedField => {
  if (encrypted.v === provider.currentVersion()) return encrypted;
  const plaintext = decryptField(encrypted, ctx, provider);
  return encryptField(plaintext, ctx, provider);
};

/** Trim + lowercase — the default normalisation the keyed hash applies before hashing, so "  Jane@x.com "
 * and "jane@x.com" hash the same. A caller with a different notion of "the same value" (e.g. a PAN's
 * canonical case) normalises itself before calling `hashFieldValue`. */
export const normalise = (value: string): string => value.trim().toLowerCase();

/**
 * Keyed hash for duplicate detection on an encrypted column (spec 27): deterministic for the same value and
 * key, different for a different key, and not a plain digest of the value — a leaked hash alone does not
 * let an attacker precompute matches outside this system.
 */
export const hashFieldValue = (value: string, hashKey: string): string =>
  createHmac("sha256", hashKey).update(normalise(value)).digest("base64");

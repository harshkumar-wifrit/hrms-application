// The TOTP secret at rest (spec 27 envelope encryption, spec 32). The ciphertext is bound to the table, column and tenant it
// was written for, so a copied value does not decrypt anywhere else. A platform admin has no tenant: they share a fixed one.
import { decryptField, encryptField, type EncryptedField } from "../field-protection/field-encryption.js";
import { fieldKeyProvider } from "../field-protection/field-encryption-provider.js";

const PLATFORM_CONTEXT = "platform";

const contextFor = (tenantId: string | null) => ({ table: "MfaFactor", column: "secret", tenantId: tenantId ?? PLATFORM_CONTEXT });

export const sealTotpSecret = (secret: string, tenantId: string | null): EncryptedField => encryptField(secret, contextFor(tenantId), fieldKeyProvider);

export const openTotpSecret = (stored: unknown, tenantId: string | null): string => decryptField(stored as EncryptedField, contextFor(tenantId), fieldKeyProvider);

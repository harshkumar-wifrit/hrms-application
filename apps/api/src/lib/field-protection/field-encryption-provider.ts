// The one place `field-encryption.ts` meets `env.ts` — keeping that file pure and this one tiny, the same
// split `tenant-scope.ts`/`prisma.ts` already use. A KMS-backed `KeyProvider` (PRD "managed key service",
// open per the India-residency decision Q-8) replaces `StaticKeyProvider` here when hosting is chosen;
// nothing outside this file would need to change.
import { env } from "../env.js";
import { hashFieldValue, StaticKeyProvider, type KeyProvider } from "./field-encryption.js";

export const fieldKeyProvider: KeyProvider = new StaticKeyProvider(env.FIELD_ENCRYPTION_KEYS);

export const hashField = (value: string): string => hashFieldValue(value, env.FIELD_HASH_KEY);
